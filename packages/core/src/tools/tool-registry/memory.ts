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
    ' workflow. Memories must stay true weeks from now: preferences,' +
    ' standing instructions, environment facts, architectural decisions.' +
    ' Write terse — one plain sentence in `summary`, no narration, no' +
    ' step-by-step detail, no code or file contents. Do NOT save anything' +
    ' transient or fast-changing: current task progress, errors or output' +
    ' just seen, things already visible in the conversation, open questions,' +
    ' or state that will differ next session (branches, versions, pending' +
    ' todos, WIP). If in doubt, do not save. If a memory with the same title' +
    ' already exists, it is updated in place — the summary replaces the' +
    ' previous one — so refresh an existing memory instead of inventing a' +
    ' near-duplicate title. Memories are saved at project level unless' +
    " `scope` is set to 'user'; a save with a different scope also removes" +
    " the stale copy from the old level's file. Use 'user' only for facts" +
    ' that must apply globally.',

  get inputSchema() {
    return inputSchema;
  },
  get outputSchema() {
    return outputSchema;
  },
  quiet: true,

  async handle({ input, toolContext: { agent } }) {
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
    .describe(
      'A short, stable name for the memory, used to update it later. ' +
        'Name the topic, not the moment.'
    ),
  summary: z
    .string()
    .min(1)
    .describe(
      'One plain, to-the-point sentence stating the fact, instruction, or ' +
        'preference. Only what will still be true next session — never ' +
        'transient conversation state or fast-changing details.'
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
