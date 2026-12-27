import type {
  LanguageModelResponseMetadata,
  ModelMessage,
  TextStreamPart,
  ToolSet,
} from 'ai';
import { Agent } from '../agent';
import { AgentBase } from '../agent-base';
import { Modality, type ModelDefinition } from '../models/types';
import { createSessionId } from '../session/session';
import { type AgentSkill, SkillInclusion } from '../skills/model';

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

/** A streamText result whose stream yields the given stream parts. */
export function mockStream(parts: TextStreamPart<ToolSet>[]): never {
  return {
    // A sync iterator is enough: `for await` falls back to it when no
    // `Symbol.asyncIterator` is present.
    stream: {
      *[Symbol.iterator]() {
        yield* parts;
      },
    },
    steps: Promise.resolve([{ response: { messages: [] } }]),
    finalStep: Promise.resolve({ usage: {} }),
  } as never;
}

export function createAgent(cwd: string = '/tmp/eccentric-test'): Agent {
  return new Agent({ signal: new AbortController().signal, cwd });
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

type ResponseModelMessage = Extract<
  ModelMessage,
  { role: 'assistant' | 'tool' }
>;

export function makeSkillResponse(skill: AgentSkill): ResponseModelMessage[] {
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
              data: { skill: skill.name },
            },
          },
        },
      ],
    },
  ];
}

export function mockModelDefinition(
  updates: Partial<ModelDefinition> = {}
): ModelDefinition {
  return {
    id: 'test-model',
    label: 'Test Model',
    contextWindow: 128_000,
    modalities: [Modality.TEXT],
    ...updates,
  };
}

/** Subclass is required because `AgentBase`'s constructor is protected. */
export class FixtureAgent extends AgentBase {
  constructor(modalities: [Modality, ...Modality[]]) {
    super({
      signal: new AbortController().signal,
      cwd: '/tmp/eccentric-agent-tests',
      sessionId: createSessionId(),
    });
    this.model = mockModelDefinition({ modalities });
  }
}

export function testAgent(
  modalities: [Modality, ...Modality[]] = [Modality.TEXT]
): AgentBase {
  return new FixtureAgent(modalities);
}
