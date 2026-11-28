import { isNil } from '@vxti/typed';
import * as z from 'zod';
import { Result } from '../../../result';
import { USE_SKILL_TOOL } from '../../skills/activated-skills';
import { createTool } from '../tool-definition';

const inputSchema = z.object({
  skill: z.string(),
});

export const useSkill = createTool({
  internalName: USE_SKILL_TOOL,
  name: 'Use a skill',
  description: `
    Use a skill to perform a task. Accepts a single argument of which tool to invoke.
    Returns the skill's instructions, which apply from then on.
  `,
  inputSchema,
  outputSchema: z.object({ skill: z.string(), content: z.string() }),

  handle({ input: { skill }, agent }) {
    const skillItem = agent.findSkill(skill);
    if (isNil(skillItem)) {
      return Result.Error(`Skill \`${skill}\` not found`);
    }

    agent.activateSkill(skillItem.name);

    return Result.Ok({
      data: { skill: skillItem.name, content: skillItem.content },
      context: { skill },
    });
  },

  inputToString: ({ input: { skill } }) => `Activating skill \`${skill}\``,
  outputToString: ({ context: { skill } }) => `Using skill \`${skill}\``,
});
