import * as z from 'zod';
import { Result } from '../../../result';
import { createTool } from '../tool-definition';

const inputSchema = z.object({
  title: z.string().min(1),
  summary: z.string().min(1),
});
const outputSchema = z.object({
  title: z.string(),
  summary: z.string(),
});

export const saveMemory = createTool({
  internalName: 'save_memory',
  name: 'Save memory',
  description:
    'Saves a durable, reusable memory about the user, this project, or their' +
    ' workflow, given a short `title` and a one-sentence `summary`. Use this' +
    ' when the user states a preference, a standing instruction, a fact about' +
    ' the project or environment, or anything worth recalling in later' +
    ' conversations. Do NOT use it for transient conversation state — things' +
    ' already in the current exchange, scratch notes, or one-off task details.',
  inputSchema,
  outputSchema,
  quiet: true,

  async handle({ input, agent }) {
    await agent.memory.save(input);

    return Result.Ok({ data: input });
  },

  inputToString: ({ input: { title } }) => `Saving memory \`${title}\``,
  outputToString: ({ output: { title } }) => `Saved memory \`${title}\``,
});
