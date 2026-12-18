import { isNil } from '@vxti/typed';
import * as z from 'zod';
import { Result } from '@eccentric-agent/utils';
import { USE_SKILL_TOOL } from '../../skills/activated-skills';
import { createTool } from '../tool-definition';

export const useSkill = createTool({
  internalName: USE_SKILL_TOOL,
  acpKind: 'other',
  name: 'Use a skill',
  description: `
    Use a skill to perform a task. Accepts a single argument of which tool to invoke.
    Returns an acknowledgement; the skill's instructions are delivered as a
    follow-up user message and apply from then on.
  `,
  inputSchema: z.object({
    skill: z
      .string()
      .describe(
        'Name of the skill to activate, exactly as it appears in your skill catalog.'
      ),
  }),
  outputSchema: z.object({ skill: z.string() }),

  handle({ input: { skill }, agent }) {
    const skillItem = agent.getSkillByName(skill);
    if (isNil(skillItem)) {
      return Result.Error(`Skill \`${skill}\` not found`);
    }

    agent.activateSkill(skillItem.name);

    return Result.Ok({
      data: { skill: skillItem.name },
      context: { skill },
    });
  },

  inputToString: ({ input: { skill } }) => `Activating skill \`${skill}\``,
  outputToString: ({ context: { skill } }) => `Using skill \`${skill}\``,
});
