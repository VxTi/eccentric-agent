import * as z from 'zod';
import { isNil, isNotNil } from '@vxti/typed';
import { requestUserInput } from '../../events/emitters/user-input';
import {
  type CancelledOptionResult,
  FREE_TEXT_INPUT_ID,
  type SelectedInputOption,
} from '../../events/events';
import { Result } from '@eccentric-agent/utils';
import { createTool } from '../tool-definition';

export const promptUserOptions = createTool({
  internalName: 'prompt_user_options',
  name: 'Prompt user options',
  acpKind: 'other',
  description:
    'THE ONLY way to ask the user a question. You MUST use this tool ANY time you need input,' +
    ' clarification, confirmation, or a decision from the user — never ask questions in plain' +
    ' assistant text. If your next message would contain a question mark directed at the user,' +
    ' stop and call this tool instead.\n\n' +
    'This includes: disambiguating an unclear request, choosing between multiple reasonable' +
    ' interpretations, confirming a destructive or irreversible action, picking a file/path/name,' +
    ' selecting a library or approach, resolving conflicts, or any other decision that should not' +
    " be made on the user's behalf.\n\n" +
    'Provide a short, specific `question` and 2–9 mutually exclusive `options`, each with a' +
    ' stable `id` (used by you to read the answer) and a human-readable `label` (shown to the' +
    ' user). Always include a catch-all option (e.g. `other`) so the user is never boxed in. The' +
    ' tool blocks until the user picks one, then returns the chosen `id` and `label`.\n\n' +
    'The user may also type a free-form answer instead of picking an option. Such answers are' +
    ' returned with the reserved id `free-text` and the typed text as `label`; treat the `label`' +
    " as the user's literal answer.\n\n" +
    'The ONLY exception: do not use this tool for questions you can answer yourself from context,' +
    ' the codebase, or sensible defaults. Prefer making a reasonable choice and stating your' +
    ' assumption when the question would be pedantic. But once you have decided a question is' +
    ' genuinely needed, it MUST go through this tool — no exceptions.',

  get inputSchema() {
    return inputSchema;
  },
  get outputSchema() {
    return outputSchema;
  },

  async handle({
    input: { options, question, selectMultiple },
    channel,
    signal,
    agent,
  }) {
    const duplicatesRes = checkForDuplicates(options);
    if (!duplicatesRes.ok) return duplicatesRes;

    const chosen = await requestUserInput({
      title: '⚠ Your attention is needed',
      description: question,
      options,
      allowMultiple: selectMultiple,
      allowTextInput: true,
      cancellable: true,
      session: channel.session,
      signal,
    }).catch(error => {
      if (!signal.aborted) throw error;
      return undefined;
    });

    if (isNil(chosen)) {
      return Result.Error(
        'Cancelled: the agent stream was aborted while awaiting user input.'
      );
    }

    // A user cancellation resolves (not rejects) with a `[cancelled: true]`
    // entry whose value/label are undefined — treat it as an error result,
    // and interrupt the turn: the user dismissed the prompt to stop the agent.
    if (isCancelledResponse(chosen[0])) {
      agent.cancelStreaming();
      return Result.Error('User cancelled the input request.');
    }

    // A response with missing entries (e.g. a dialog bug submitting an
    // out-of-range row) is not a selection; report it instead of crashing.
    if (chosen.some(match => isNil(match))) {
      return Result.Error('The input dialog returned an invalid selection.');
    }

    return Result.Ok({
      data: {
        selectedOptions: chosen.map(match => ({
          selectedId: match.value,
          selectedLabel: match.label,
        })),
      },
      context: { question },
    });
  },

  inputToString: ({ input: { question } }) => `Asking user \`${question}\``,
  outputToString({ output: { selectedOptions }, context: { question } }) {
    const selected = selectedOptions
      .map(opt =>
        opt.selectedId === FREE_TEXT_INPUT_ID && isNotNil(opt.selectedLabel)
          ? sanitizeUserText(opt.selectedLabel)
          : opt.selectedLabel
      )
      .join(', ');

    return `${question}:\n\`${selected}\``;
  },
});

const optionSchema = z.object({
  value: z
    .string()
    .min(1)
    .describe(
      'Stable, short identifier for this option (e.g. `overwrite`, `create_new`). Returned to you' +
        ' verbatim when the user picks this option, so use it as the key to branch on.'
    ),
  label: z
    .string()
    .min(1)
    .describe(
      'Human-readable label shown to the user for this option. Keep it short and unambiguous.'
    ),
});

const inputSchema = z.object({
  question: z
    .string()
    .min(1)
    .describe(
      'The question to show the user. Be specific about what is ambiguous and why a decision is' +
        ' needed.'
    ),
  options: z
    .array(optionSchema)
    .min(2)
    .max(9)
    .describe(
      'Between 2 and 9 mutually exclusive options for the user to choose from. Each must have a' +
        ' unique `id`. Always include a catch-all option (e.g. `other` / `something_else`) so the' +
        ' user can escape if none of your proposed options fit.'
    ),
  selectMultiple: z
    .boolean()
    .describe(
      'Whether the selection of multiple options is required. By default, this is not the case'
    )
    .optional()
    .default(false),
});

const outputSchema = z.object({
  selectedOptions: z.array(
    z.object({
      selectedId: z.string(),
      selectedLabel: z.string(),
    })
  ),
});

function checkForDuplicates(
  options: z.infer<typeof optionSchema>[]
): Result<undefined, string> {
  const ids = new Set<string>();
  for (const opt of options) {
    if (ids.has(opt.value)) {
      return Result.Error(
        `Duplicate option id "${opt.value}". Each option must have a unique id.`
      );
    }
    ids.add(opt.value);
  }

  return Result.Ok(undefined);
}

function isCancelledResponse(
  match: SelectedInputOption | undefined
): match is CancelledOptionResult {
  return match?.cancelled === true;
}

// The result string renders inside a backtick code span, where backslash
// escapes are inert — swapping ticks for apostrophes is the only way to keep
// user-typed text from breaking the markdown renderer.
function sanitizeUserText(text: string): string {
  return text.replaceAll('`', "'");
}
