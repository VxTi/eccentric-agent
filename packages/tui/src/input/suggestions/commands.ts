import {
  AppView,
  Command,
  CommandAvailability,
  getAgentCommands,
  type Agent,
  ReasoningEffort,
  ConfigKey,
  isActiveSkill,
  SkillInclusion,
  type StatefulAgentSkill,
  getModelCatalog,
  requestAppView,
  requestUserInput,
} from '@eccentric-agent/core';
import type { Suggestion } from './types';
import { isNil } from '@vxti/typed';
import { clearMessages, exitApp, store } from '../../state';
import { MessageType, ellipsize, Position } from '@eccentric-agent/utils';

const SKILL_ACTIVE_MARKER = '✓';

function buildSkillDescription(skill: StatefulAgentSkill): string {
  const description = ellipsize(skill.description, 100, Position.END);
  return isActiveSkill(skill)
    ? `${SKILL_ACTIVE_MARKER} ${description}`
    : description;
}

export function getCommandSuggestions(agent: Agent): Suggestion[] {
  // Skills are built below with TUI-specific state (active marker, disabled
  // reason), so only the built-in commands come from core.
  const builtIn: Suggestion[] = getAgentCommands(agent, CommandAvailability.TUI)
    .filter(command => command.type === 'command')
    .map(command => ({
      value: command.name,
      description: command.description,
    }));
  const skills: Suggestion[] = agent.skills.map(s => {
    const base = {
      value: s.name,
      description: buildSkillDescription(s),
    };

    if (s.inclusion === SkillInclusion.ALWAYS)
      return {
        ...base,
        disabled: true,
        disabledReason: 'This skill is always enabled',
      };
    return base;
  });
  const byName = (a: Suggestion, b: Suggestion) =>
    a.value.localeCompare(b.value);

  return [
    ...builtIn.sort(byName),
    ...skills.filter(s => !s.disabled).sort(byName),
    ...skills.filter(s => s.disabled).sort(byName),
  ];
}

export function openEffortMenu(agent: Agent) {
  void requestUserInput({
    session: agent.session,
    title: 'Reasoning effort',
    description:
      'Select the reasoning effort level to use for subsequent requests.',
    options: Object.values(ReasoningEffort).map(level => ({
      label: level === agent.reasoningEffort ? `${level} (current)` : level,
      value: level,
    })),
    cancellable: true,
  }).then(([result]) => {
    if (isNil(result)) return;

    if (result.cancelled) {
      return;
    }

    agent.setConfigValue(ConfigKey.REASONING_EFFORT, result.value);
    agent.session.eventEmitter.emitMessage({
      type: MessageType.GENERIC,
      content: `Reasoning effort set to \`${result.value}\``,
    });
  });
}

export function openModelMenu(agent: Agent) {
  void requestUserInput({
    session: agent.session,
    title: 'Model',
    description: 'Select the model to use for subsequent requests.',
    options: getModelCatalog().map(model => ({
      label:
        model.id === agent.model.id ? `${model.label} (current)` : model.label,
      value: model,
    })),
    search: true,
    cancellable: true,
  }).then(([result]) => {
    if (isNil(result)) return;

    if (result.cancelled) {
      return;
    }
    agent.model = result.value;
    agent.session.eventEmitter.emitMessage({
      type: MessageType.GENERIC,
      // A catalog entry's `id` is a provider model-id string, though the
      // `LanguageModel` union also admits model instances.
      content: `Model set to \`${result.value.label}\``,
    });
  });
}

export async function processCommand(command: string, agent: Agent) {
  const commands = getCommandSuggestions(agent);
  if (!commands.some(c => c.value === command)) {
    return;
  }

  const dispatch = store.dispatch;

  switch (command) {
    case Command.CLEAR: {
      agent.clear();
      dispatch(clearMessages());
      // Cleared context: the ↓ total resets and the occupancy snapshot drops
      // to zero.
      agent.session.eventEmitter.emitResponseTokens({ output: 0, reset: true });
      agent.session.eventEmitter.emitContextUsage({ input: 0, output: 0 });
      break;
    }
    case Command.COMPACT:
      void agent.compact();
      break;
    case Command.DIFF: {
      requestAppView(AppView.DIFF);
      break;
    }
    case Command.EFFORT:
      openEffortMenu(agent);
      break;
    case Command.MODEL:
      openModelMenu(agent);
      break;
    case Command.MCP: {
      requestAppView(AppView.MCP_OVERVIEW);
      break;
    }
    case Command.LSP: {
      requestAppView(AppView.LSP_OVERVIEW);
      break;
    }
    case Command.QUIT:
    case 'exit': {
      exitApp();
      break;
    }
    case Command.SYSTEM_PROMPT:
      agent.session.eventEmitter.emitMessage({
        type: MessageType.GENERIC,
        content: `Here is the system prompt:\n\n${await agent.getSystemPrompt()}`,
      });
      break;
    default: {
      const skill = agent.skills.find(
        s => s.name === command && s.inclusion !== SkillInclusion.ALWAYS
      );

      if (isNil(skill)) {
        agent.session.eventEmitter.emitMessage({
          type: MessageType.ASSISTANT,
          content: `Unable to load skill \`${command}\``,
        });
        return;
      }
      if (isActiveSkill(skill)) {
        agent.deactivateSkill(skill.name);
        agent.session.eventEmitter.emitMessage({
          type: MessageType.ASSISTANT,
          content: `Deactivated skill \`${command}\``,
        });
        return;
      }
      agent.session.eventEmitter.emitMessage({
        type: MessageType.ASSISTANT,
        content: `Using skill \`${command}\``,
      });
      agent.activateSkill(skill.name);
    }
  }
}
