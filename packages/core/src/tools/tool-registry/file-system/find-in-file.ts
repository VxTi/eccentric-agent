import * as z from 'zod';
import { Result } from '@eccentric-agent/utils';
import { readFile, stat } from 'fs/promises';
import { createTool } from '../../tool-definition';

export const findInFile = createTool({
  internalName: 'find_in_file',
  acpKind: 'search',
  name: 'Find in file',
  description:
    'Searches the contents of a single file for a substring or regular expression and returns each match' +
    ' with its line number, column, the matched text, and the full line of context. Use this tool when you' +
    ' already know which file to inspect (for example obtained via `find_file`) and need to locate specific' +
    ' symbols, identifiers, error strings, or text fragments inside it. Prefer this over reading the entire' +
    ' file when only specific occurrences are relevant. ONLY use this tool when the current context does not' +
    ' already contain the information being searched for.',

  get inputSchema() {
    return inputSchema;
  },
  get outputSchema() {
    return outputSchema;
  },

  async handle({
    input: { filePath, caseSensitive, isRegex, maxResults, pattern },
  }) {
    const stats = await stat(filePath);
    if (stats.isDirectory()) {
      return Result.Error(`File path ${filePath} is a directory`);
    }

    const content = await readFile(filePath, 'utf-8');
    const lines = content.split(/\r?\n/);

    const flags = caseSensitive === false ? 'gi' : 'g';
    const regex = isRegex
      ? new RegExp(pattern, flags)
      : new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags);

    const matches: Match[] = [];
    const limit = maxResults ?? Infinity;

    for (let i = 0; i < lines.length && matches.length < limit; i++) {
      const line = lines[i] ?? '';
      regex.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = regex.exec(line)) !== null && matches.length < limit) {
        matches.push({
          line: i + 1,
          column: m.index + 1,
          match: m[0],
          lineContent: line,
        });
        if (m[0].length === 0) regex.lastIndex++;
      }
    }

    return Result.Ok({ data: { matches }, context: { pattern, filePath } });
  },

  inputToString({ input: { pattern, filePath } }) {
    return `Looking for pattern \`${pattern}\` in \`${filePath}\``;
  },

  outputToString({
    output: { matches },
    context: { pattern, filePath },
  }): string {
    if (matches.length === 0) {
      return `Found no matches for pattern \`${pattern}\` in \`${filePath}\``;
    }
    const formattedMatches = matches
      .map(match => `${match.line}: \`${match.lineContent}\``)
      .join('\n');
    return `Found ${matches.length} match${matches.length === 1 ? 's' : 'es'} for pattern \`${pattern}\` in \`${filePath}\`:\n\`\`\`\n${formattedMatches}\n\`\`\``;
  },
});

const inputSchema = z.object({
  filePath: z.string().describe('The absolute path of the file to search in'),
  pattern: z
    .string()
    .describe(
      'The substring or regular expression pattern to search for within the file'
    ),
  isRegex: z
    .boolean()
    .optional()
    .describe(
      'Whether to interpret `pattern` as a regular expression. Defaults to false (literal substring match).'
    ),
  caseSensitive: z
    .boolean()
    .optional()
    .describe('Whether the match should be case-sensitive. Defaults to true.'),
  maxResults: z
    .number()
    .optional()
    .describe(
      'The maximum number of matches to return. When omitted, all matches are returned.'
    ),
});

const matchSchema = z.object({
  line: z.number().describe('The 1-based line number where the match occurred'),
  column: z
    .number()
    .describe('The 1-based column at which the match starts on the line'),
  match: z.string().describe('The exact text that matched the pattern'),
  lineContent: z
    .string()
    .describe('The full content of the line containing the match'),
});
type Match = z.infer<typeof matchSchema>;

const outputSchema = z.object({
  matches: z
    .array(matchSchema)
    .describe('All locations within the file where the pattern was found'),
});
