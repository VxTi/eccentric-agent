import type { LanguageModelResponseMetadata, ModelMessage } from 'ai';
import { Agent } from '../lib/agent/agent';
import {
  SkillInclusion,
  type AgentSkill,
  type StatefulSkillMap,
} from '../lib/agent/skills/model';

/** A streamText result whose promises resolve immediately and carry nothing. */
export function mockSuccessfulStream(
  responseMessages: LanguageModelResponseMetadata['messages'] = []
): never {
  return {
    stream: (async function* emptyStream() {})(),
    steps: Promise.resolve([{ response: { messages: responseMessages } }]),
    finalStep: Promise.resolve({ usage: {} }),
  } as never;
}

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
