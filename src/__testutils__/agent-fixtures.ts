import type { ModelMessage } from 'ai';
import { Agent } from '../lib/agent/agent';
import {
  SkillInclusion,
  type AgentSkill,
  type StatefulSkillMap,
} from '../lib/agent/skills/model';
import { streamTextMock } from './mock-ai';

export function createAgent(cwd: string = '/tmp/eccentric-test'): Agent {
  return new Agent(new AbortController().signal, cwd);
}

export function makeSkill(input: {
  name: string;
  description?: string;
  inclusion?: SkillInclusion;
  content?: string;
}): AgentSkill {
  return {
    name: input.name,
    description: input.description ?? `Description of ${input.name}`,
    inclusion: input.inclusion ?? SkillInclusion.AUTO,
    content: input.content ?? `Content of ${input.name}`,
    path: `/skills/${input.name}.md`,
  };
}

/** Renders a skill as SKILL.md file content: YAML front matter plus body. */
export function skillMarkdown(skill: AgentSkill): string {
  return `---\nname: ${skill.name}\ndescription: ${skill.description}\n---\n${skill.content}`;
}

export function makeSkillMap(
  ...skills: (AgentSkill & { active?: boolean })[]
): StatefulSkillMap {
  return new Map(skills.map(skill => [skill.name, skill]));
}

export function systemPromptOfCall(callIndex: number): string {
  const [request] = streamTextMock.mock.calls[callIndex] as [
    { messages: { role: string; content: string }[] },
  ];
  return request.messages[0]?.content ?? '';
}

export function userTextsOfCall(callIndex: number): string[] {
  const [request] = streamTextMock.mock.calls[callIndex] as [
    { messages: ModelMessage[] },
  ];
  return request.messages
    .filter(message => message.role === 'user')
    .map(message => message.content)
    .filter((content): content is string => typeof content === 'string');
}

export function countUserTextsContaining(
  callIndex: number,
  text: string
): number {
  return userTextsOfCall(callIndex).filter(content => content.includes(text))
    .length;
}

type ResponseModelMessage = Extract<
  ModelMessage,
  { role: 'assistant' | 'tool' }
>;

export function useSkillResponse(skill: AgentSkill): ResponseModelMessage[] {
  return [
    {
      role: 'assistant',
      content: [
        {
          type: 'tool-call',
          toolCallId: 'call-1',
          toolName: 'use_skill',
          input: { skill: skill.name },
        },
      ],
    },
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: 'call-1',
          toolName: 'use_skill',
          output: {
            type: 'json',
            value: {
              ok: true,
              data: { skill: skill.name, content: skill.content },
            },
          },
        },
      ],
    },
  ];
}
