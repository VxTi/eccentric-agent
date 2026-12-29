import type { Capabilities } from './agent-instance';
import { isNil } from '@vxti/typed';
import { SkillInclusion } from './skills/model';

export const Command = {
  CLEAR: 'clear',
  EFFORT: 'effort',
  COMPACT: 'compact',
  MODEL: 'model',
  DIFF: 'diff',
  QUIT: 'quit',
  MCP: 'mcp',
  LSP: 'lsp',
  SYSTEM_PROMPT: 'system-prompt',
};

interface ICommand {
  name: string;
  description: string;
}

export enum CommandAvailability {
  ALL = '*',
  TUI = 'tui',
  ACP = 'acp',
}

/** A slash command an agent front end can offer for this session. */
export interface AgentBaseCommand extends ICommand {
  type: 'command';
  availability: CommandAvailability;
}

export interface AgentSkillCommand extends ICommand {
  type: 'skill';
}

export type AgentCommand = AgentBaseCommand | AgentSkillCommand;

const CommandType = {
  Regular: (
    name: string,
    description: string,
    availability: CommandAvailability = CommandAvailability.ALL
  ): AgentBaseCommand => ({
    type: 'command',
    name,
    description,
    availability,
  }),
  Skill: (name: string, description: string): AgentSkillCommand => ({
    type: 'skill',
    name,
    description,
  }),
};

/**
 * The agent-level slash commands offered by every front end, plus front
 * end-specific ones (the TUI-only views and actions). These definitions live
 * here so the TUI and other clients cannot drift apart.
 */
export const AGENT_COMMANDS: AgentBaseCommand[] = [
  CommandType.Regular(Command.CLEAR, 'Clears the context window'),
  CommandType.Regular(
    Command.COMPACT,
    'Summarizes the conversation to free context window space'
  ),
  CommandType.Regular(Command.EFFORT, 'Cycles the reasoning effort level'),
  CommandType.Regular(Command.MODEL, 'Selects the model used for inference'),
  CommandType.Regular(
    Command.DIFF,
    'Shows a rich diff of the files changed this session',
    CommandAvailability.TUI
  ),
  CommandType.Regular(Command.QUIT, 'Exits the agent', CommandAvailability.TUI),
  CommandType.Regular(
    Command.MCP,
    'Shows loaded MCP servers and their tools',
    CommandAvailability.TUI
  ),
  CommandType.Regular(
    Command.LSP,
    'Shows active and available language servers',
    CommandAvailability.TUI
  ),
  CommandType.Regular(
    Command.SYSTEM_PROMPT,
    'Prints the current system prompt',
    CommandAvailability.TUI
  ),
];

/** The commands for an agent's session: the built-ins plus one command per
 *  toggleable skill, always-included skills excluded because they cannot be
 *  switched off. With `availability`, a front end asks for its commands:
 *  agent-level commands qualify when shared with every front end or scoped to
 *  exactly that front end. Skills carry no availability and are always
 *  offered, since they belong to the agent rather than any front end. */
export function getAgentCommands(
  capabilities: Capabilities,
  availability?: Exclude<CommandAvailability, CommandAvailability.ALL>
): AgentCommand[] {
  const skills = capabilities.skills
    .filter(skill => skill.inclusion !== SkillInclusion.ALWAYS)
    .map(skill => CommandType.Skill(skill.name, skill.description));
  const baseCommands = isNil(availability)
    ? AGENT_COMMANDS
    : AGENT_COMMANDS.filter(
        command =>
          command.availability === CommandAvailability.ALL ||
          command.availability === availability
      );
  return [...baseCommands, ...skills];
}
