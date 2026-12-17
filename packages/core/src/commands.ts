import { type AgentBase } from './agent-base';
import { SkillInclusion } from './skills/model';

/** A slash command an agent front end can offer for this session. */
export interface AgentCommand {
  name: string;
  description: string;
}

/**
 * The agent-level slash commands every front end offers. Front ends may add
 * their own UI-only commands on top, but these definitions live here so the
 * TUI and other clients cannot drift apart.
 */
export const AGENT_COMMANDS: readonly AgentCommand[] = [
  { name: 'clear', description: 'Clears the context window' },
  {
    name: 'compact',
    description: 'Summarizes the conversation to free context window space',
  },
  { name: 'effort', description: 'Cycles the reasoning effort level' },
  { name: 'model', description: 'Selects the model used for inference' },
];

/** The commands for an agent's session: the built-ins plus one command per
 *  toggleable skill, always-included skills excluded because they cannot be
 *  switched off. */
export function getAgentCommands(agent: AgentBase): AgentCommand[] {
  const skills = agent.skills
    .filter(skill => skill.inclusion !== SkillInclusion.ALWAYS)
    .map(skill => ({ name: skill.name, description: skill.description }));
  return [...AGENT_COMMANDS, ...skills];
}
