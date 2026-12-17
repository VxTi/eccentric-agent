import {
  AppView,
  type Agent,
  ReasoningEffort,
  ConfigKey,
  isActiveSkill,
  SkillInclusion,
  type StatefulAgentSkill,
  getModelCatalog,
  requestAppView,
  emitMessage,
  emitResponseTokensEvent,
  emitContextUsageEvent,
  requestUserInput,
} from '@eccentric-agent/core';
import type { Suggestion } from './types';
import { isNil } from '@vxti/typed';
import { clearMessages, exitApp, store } from '../../state';
import { MessageType, ellipsize, Position } from '@eccentric-agent/utils';

const SUPPORTED_COMMANDS = [
  { value: 'clear', description: 'Clears the context window' },
  {
    value: 'compact',
    description: 'Summarizes the conversation to free context window space',
  },
  {
    value: 'diff',
    description: 'Shows a rich diff of the files changed this session',
  },
  { value: 'effort', description: 'Cycles the reasoning effort level' },
  { value: 'quit', description: 'Exits the agent' },
  { value: 'model', description: 'Selects the model used for inference' },
  { value: 'mcp', description: 'Shows loaded MCP servers and their tools' },
  {
    value: 'lsp',
    description: 'Shows active and available language servers',
  },
  { value: 'system-prompt', description: 'Prints the current system prompt' },
] as const satisfies Suggestion[];

const SKILL_ACTIVE_MARKER = '✓';

function buildSkillDescription(skill: StatefulAgentSkill): string {
  const description = ellipsize(skill.description, 100, Position.END);
  return isActiveSkill(skill)
    ? `${SKILL_ACTIVE_MARKER} ${description}`
    : description;
}

export function getCommandSuggestions(agent: Agent): Suggestion[] {
  const builtIn: Suggestion[] = [...SUPPORTED_COMMANDS];
  const skills: Suggestion[] = agent.skills.map(s => ({
    value: s.name,
    ...(s.inclusion === SkillInclusion.ALWAYS
      ? {
          disabled: true,
          disabledReason: 'This skill is always enabled',
        }
      : {}),
    description: buildSkillDescription(s),
  }));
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
    session: agent,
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
    emitMessage(agent, {
      type: MessageType.GENERIC,
      content: `Reasoning effort set to \`${result.value}\``,
    });
  });
}

export function openModelMenu(agent: Agent) {
  void requestUserInput({
    session: agent,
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
    emitMessage(agent, {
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
    case 'clear': {
      agent.clear();
      dispatch(clearMessages());
      emitResponseTokensEvent(agent, { output: 0, reset: true });
      emitContextUsageEvent(agent, { input: 0, output: 0 });
      break;
    }
    case 'compact':
      void agent.compact();
      break;
    case 'diff': {
      requestAppView(AppView.DIFF);
      break;
    }
    case 'effort':
      openEffortMenu(agent);
      break;
    case 'model':
      openModelMenu(agent);
      break;
    case 'mcp': {
      requestAppView(AppView.MCP_OVERVIEW);
      break;
    }
    case 'lsp': {
      requestAppView(AppView.LSP_OVERVIEW);
      break;
    }
    case 'exit':
    case 'quit': {
      exitApp();
      break;
    }
    case 'system-prompt':
      emitMessage(agent, {
        type: MessageType.GENERIC,
        content: `Here is the system prompt:\n\n${await agent.getSystemPrompt()}`,
      });
      break;
    default: {
      const skill = agent.skills.find(
        s => s.name === command && s.inclusion !== SkillInclusion.ALWAYS
      );

      if (isNil(skill)) {
        emitMessage(agent, {
          type: MessageType.ASSISTANT,
          content: `Unable to load skill \`${command}\``,
        });
        return;
      }
      if (isActiveSkill(skill)) {
        agent.deactivateSkill(skill.name);
        emitMessage(agent, {
          type: MessageType.ASSISTANT,
          content: `Deactivated skill \`${command}\``,
        });
        return;
      }
      emitMessage(agent, {
        type: MessageType.ASSISTANT,
        content: `Using skill \`${command}\``,
      });
      agent.activateSkill(skill.name);
    }
  }
}
