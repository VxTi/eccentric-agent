import * as z from 'zod';
import { Result } from '../../../result';
import { createTool } from '../tool-definition';

const inputSchema = z.object();
const outputSchema = z.object({
  formatted: z.string(),
  timeZone: z.string(),
  iso: z.string(),
});

export const getUserTime = createTool({
  internalName: 'get_user_time',
  name: 'Get user time',
  description:
    "Returns the user's current local date and time as a human-readable string, along with the" +
    ' resolved IANA time zone and the raw ISO 8601 timestamp. Use this tool when you need to know' +
    " *when* it is for the user — for example to answer 'what time is it?', to timestamp output," +
    ' or to reason about deadlines relative to "now". Takes no arguments.',
  inputSchema,
  outputSchema,

  handle() {
    const now = new Date();
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

    const formatted = new Intl.DateTimeFormat(undefined, {
      dateStyle: 'full',
      timeStyle: 'long',
      timeZone,
    }).format(now);

    return Result.Ok({
      data: {
        formatted,
        timeZone,
        iso: now.toISOString(),
      },
    });
  },

  inputToString: () => 'Getting current user time',
  outputToString: ({ output: { formatted } }) =>
    `Current user time is \`${formatted}\``,
});
