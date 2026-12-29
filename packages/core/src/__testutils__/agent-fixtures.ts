import type {
  LanguageModelResponseMetadata,
  ModelMessage,
  TextStreamPart,
  ToolSet,
} from 'ai';
import { AgentInstance, type AgentInstanceProps } from '../agent-instance';
import { Agent } from '../agent';
import { AbstractAgent } from '../agent-base';
import { SessionLogger } from '../logger';
import { Modality, type ModelDefinition } from '../models/types';
import { Session } from '../session';
import { type AgentSkill, SkillInclusion } from '../skills/model';
import { MockAgent, type MockAgentProps } from './mock-agent';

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
  return new Agent({ session: new Session({}), cwd });
}

/** MockAgent is a structural double for Agent, not a subclass; the single
 *  cast that bridges the two lives here so no call site needs one. */
export function mockAgent(
  updates: Partial<MockAgentProps> = {}
): MockAgent & Agent {
  return new MockAgent(updates) as unknown as MockAgent & Agent;
}

export function mockAgentInstance(
  agent: Agent,
  updates: Partial<Pick<AgentInstanceProps, 'mcpServers'>> = {}
): AgentInstance {
  return new AgentInstance({
    agent,
    session: agent.session,
    logger: new SessionLogger(agent.session.id),
    ...updates,
  });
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

/** Subclass is required because `AbstractAgent`'s constructor is protected. */
export class FixtureAgent extends AbstractAgent {
  constructor(modalities: [Modality, ...Modality[]]) {
    super({
      cwd: '/tmp/eccentric-agent-tests',
      session: new Session({}),
    });
    this.model = mockModelDefinition({ modalities });
  }
}

export function testAgent(
  modalities: [Modality, ...Modality[]] = [Modality.TEXT]
): AbstractAgent {
  return new FixtureAgent(modalities);
}
