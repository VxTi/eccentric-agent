import * as z from 'zod';
import { Result } from '@eccentric-agent/utils';
import { ConfigScope } from '../../config/types';
import { createTool } from '../tool-definition';

export const saveMemory = createTool({
  internalName: 'save_memory',
  acpKind: 'other',
  name: 'Save memory',
  description:
    'Saves a durable, reusable memory about the user, this project, or their' +
    ' workflow, given a short `title` and a one-sentence `summary`. Use this' +
    ' when the user states a preference, a standing instruction, a fact about' +
    ' the project or environment, or anything worth recalling in later' +
    ' conversations. If a memory with the same title already exists, it is' +
    ' updated in place — the summary replaces the previous one — so use this' +
    ' to correct or refresh a stale memory instead of inventing a new title.' +
    " Memories are saved at project level unless `scope` is set to 'user'; a" +
    ' save with a different scope also removes the stale copy from the old' +
    " level's file. Do NOT use it for transient conversation state — things" +
    ' already in the current exchange, scratch notes, or one-off task details.',

  get inputSchema() {
    return inputSchema;
  },
  get outputSchema() {
    return outputSchema;
  },
  quiet: true,

  async handle({ input, agent }) {
    await agent.memory.save(
      { title: input.title, summary: input.summary },
      { scope: input.scope }
    );

    return Result.Ok({ data: { title: input.title, summary: input.summary } });
  },

  inputToString: ({ input: { title } }) => `Saving memory \`${title}\``,
  outputToString: ({ output: { title } }) => `Saved memory \`${title}\``,
});

const inputSchema = z.object({
  title: z
    .string()
    .min(1)
    .describe('A short, stable name for the memory, used to update it later.'),
  summary: z
    .string()
    .min(1)
    .describe(
      'One sentence carrying the fact, instruction, or preference to remember.'
    ),
  scope: z
    .enum(ConfigScope)
    .optional()
    .describe(
      'Where to persist: project-level (default) or user-level for memories ' +
        'that must be global. Only set user when the memory is required to be ' +
        'saved globally.'
    ),
});
const outputSchema = z.object({
  title: z.string(),
  summary: z.string(),
});
