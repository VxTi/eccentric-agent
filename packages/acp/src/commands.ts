import {
  type AgentContext,
  type AvailableCommand,
} from '@agentclientprotocol/sdk/experimental/v2';
import {
  AgentEvents,
  ConfigKey,
  emitContextUsageEvent,
  emitMessage,
  getAgentCommands,
  getModelCatalog,
  isAlwaysIncluded,
  isActiveSkill,
  ReasoningEffort,
  type Agent,
  type AgentBase,
} from '@eccentric-agent/core';
import {
  type EventCleanupFn,
  MessageType,
  type Optional,
  optional,
} from '@eccentric-agent/utils';
import { isNil } from '@vxti/typed';
import { logSession } from './logger';

/** A session command as the versions share it: v2's `AvailableCommand` adds
 *  the `type: 'command'` discriminator on top. */
export interface AgentCommand {
  name: string;
  description: string;
}

/** The commands advertised to the client for a session, version-neutrally:
 *  the agent-level commands shared with the TUI plus one command per
 *  toggleable skill. */
export function toAgentCommands(agent: AgentBase): AgentCommand[] {
  return getAgentCommands(agent).map(({ name, description }) => ({
    name,
    description,
  }));
}

/** The commands advertised to the client for a session, in the v2 wire
 *  shape. */
export function toAvailableCommands(agent: AgentBase): AvailableCommand[] {
  return toAgentCommands(agent).map(command => ({
    ...command,
    // v2 entries carry a `type` discriminator in their serialized form.
    type: 'command' as const,
  }));
}

/** Delivers the current command list to the client. */
export async function notifyAvailableCommands(
  client: AgentContext,
  agent: AgentBase,
  sessionId: string
): Promise<void> {
  await client.notify('session/update', {
    sessionId,
    update: {
      sessionUpdate: 'available_commands_update',
      availableCommands: toAvailableCommands(agent),
    },
  });
}

/** Re-delivers the command list whenever the agent's skills change, so the
 *  advertised list follows `SKILL_LOADED` / `SKILL_ACTIVATED` /
 *  `SKILL_DEACTIVATED`. Returns the detach function. */
export function watchSkillCommands(
  agent: AgentBase,
  sessionId: string,
  send: () => Promise<void>
): EventCleanupFn {
  const events = [
    AgentEvents.SKILL_LOADED,
    AgentEvents.SKILL_ACTIVATED,
    AgentEvents.SKILL_DEACTIVATED,
  ];
  const onSkillChange = (): void => {
    void send().catch(error =>
      logSession(
        sessionId,
        'failed to deliver available_commands_update to client',
        'error',
        error
      )
    );
  };
  events.forEach(event => agent.on(event, onSkillChange));
  return () => events.forEach(event => agent.off(event, onSkillChange));
}

/** A `/command` line of a prompt: the name up to the first whitespace, with
 *  everything after it as the command's input. */
export interface SlashCommand {
  name: string;
  args: string;
}

/** Parses a prompt beginning with `/<command>`; a prompt without the slash
 *  prefix is not a command. */
export function parseSlashCommand(text: string): Optional<SlashCommand> {
  if (!text.startsWith('/')) return optional();

  const body = text.slice(1);
  const separator = body.search(/\s/);
  if (separator === -1) return optional({ name: body, args: '' });

  return optional({
    name: body.slice(0, separator),
    args: body.slice(separator).trim(),
  });
}

/** Whether `name` is one of the session's advertised commands; only those are
 *  run, any other slash-prefixed prompt stays an ordinary prompt. */
export function isAdvertisedCommand(agent: AgentBase, name: string): boolean {
  return getAgentCommands(agent).some(command => command.name === name);
}

/** Runs an advertised command's agent-level operation; feedback reaches the
 *  client through the messages the agent emits during the turn. */
export async function executeAgentCommand(
  agent: Agent,
  command: SlashCommand
): Promise<void> {
  switch (command.name) {
    case 'clear':
      agent.clear();
      emitContextUsageEvent(agent, { input: 0, output: 0 });
      return;
    case 'compact':
      await agent.compact();
      return;
    case 'effort':
      applyReasoningEffort(agent, command.args);
      return;
    case 'model':
      applyModel(agent, command.args);
      return;
    default:
      toggleSkill(agent, command.name);
  }
}

/** Without input the effort cycles to the next level, wrapping around; with
 *  input it names the level to set. The TUI offers the same command behind a
 *  picker. */
function applyReasoningEffort(agent: AgentBase, args: string): void {
  const efforts = Object.values(ReasoningEffort);
  if (args === '') {
    const index = efforts.indexOf(agent.reasoningEffort);
    const next = efforts[(index + 1) % efforts.length] as ReasoningEffort;
    setReasoningEffort(agent, next);
    return;
  }

  if (!efforts.includes(args as ReasoningEffort)) {
    emitMessage(agent, {
      type: MessageType.GENERIC,
      failure: true,
      content: `Unknown reasoning effort \`${args}\``,
    });
    return;
  }
  setReasoningEffort(agent, args as ReasoningEffort);
}

function setReasoningEffort(agent: AgentBase, effort: ReasoningEffort): void {
  agent.setConfigValue(ConfigKey.REASONING_EFFORT, effort);
  emitMessage(agent, {
    type: MessageType.GENERIC,
    content: `Reasoning effort set to \`${effort}\``,
  });
}

/** The input names a model from the catalog by id; without input the current
 *  model is reported, since the TUI's picker has no protocol equivalent. */
function applyModel(agent: AgentBase, args: string): void {
  if (args === '') {
    emitMessage(agent, {
      type: MessageType.GENERIC,
      content: `Model is \`${agent.model.label}\``,
    });
    return;
  }

  const model = getModelCatalog().find(candidate => candidate.id === args);
  if (isNil(model)) {
    emitMessage(agent, {
      type: MessageType.GENERIC,
      failure: true,
      content: `Unknown model \`${args}\``,
    });
    return;
  }

  agent.model = model;
  emitMessage(agent, {
    type: MessageType.GENERIC,
    content: `Model set to \`${model.label}\``,
  });
}

/** A skill name toggles the skill, exactly like the TUI's command. */
function toggleSkill(agent: AgentBase, name: string): void {
  const skill = agent.skills.find(
    candidate => candidate.name === name && !isAlwaysIncluded(candidate)
  );
  if (isNil(skill)) {
    emitMessage(agent, {
      type: MessageType.GENERIC,
      failure: true,
      content: `Unable to load skill \`${name}\``,
    });
    return;
  }
  if (isActiveSkill(skill)) {
    agent.deactivateSkill(name);
    emitMessage(agent, {
      type: MessageType.GENERIC,
      content: `Deactivated skill \`${name}\``,
    });
    return;
  }
  emitMessage(agent, {
    type: MessageType.GENERIC,
    content: `Using skill \`${name}\``,
  });
  agent.activateSkill(name);
}
