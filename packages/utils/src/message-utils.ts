import { capitalize } from './string-utils';
import { type FilePath } from './fs';
import {
  diffLanguageForFile,
  generateSideBySideDiff,
  lineCount,
  type SideBySideDiff,
} from './diff-utils';
import {
  entries,
  isNonEmptyArray,
  isNonEmptyString,
  isNotNil,
  type Nullable,
} from '@vxti/typed';
import chalk from 'chalk';
import {
  type CollapsedToolCalls,
  type DiffMessagePart,
  type Message,
  MessagePartType,
  MessageType,
  type ToolCallMessage,
} from './types/messages';
import { basename, dirname } from 'node:path';

/** Human-readable summaries for collapsed tool-call listings, keyed by the
 *  tool's internal name. Tools without an entry fall back to `name ×count`. */
const TOOL_COLLAPSE_SUMMARIES: Partial<
  Record<string, (count: number) => string>
> = {
  list_mcp_tools: () => 'listed MCP tools',
  call_mcp_tool: count =>
    `called ${count} MCP ${count === 1 ? 'tool' : 'tools'}`,
  read_file: count => `read ${count} ${count === 1 ? 'file' : 'files'}`,
  grep: count => `looked for ${count} ${count === 1 ? 'pattern' : 'patterns'}`,
  shell: count => `ran ${count} ${count === 1 ? 'command' : 'commands'}`,
  create_file: count => `created ${count} ${count === 1 ? 'file' : 'files'}`,
  find_file: count => `looked for ${count} ${count === 1 ? 'file' : 'files'}`,
  use_skill: count => `used ${count} ${count === 1 ? 'skill' : 'skills'}`,
  create_task_list: () => 'created a task-list', // should technically never be called more than once
  update_task_list: count =>
    count === 1 ? 'updated a task-list' : `made ${count} task-list updates`,
  replace_in_file: count =>
    `${count} file ${count === 1 ? 'update' : 'updates'}`,
  find_in_file: count =>
    `looked for ${count} ${count === 1 ? 'pattern' : 'patterns'} in files`,
  web_fetch: count => `read ${count} web${count === 1 ? 'page' : 'pages'}`,
  web_search: count => `searched ${count} ${count === 1 ? 'site' : 'sites'}`,
  lsp: count => `Used LSP ${count} time${count === 1 ? '' : 's'}`,
};

function isCollapsableTool(tool: Nullable<string>) {
  switch (tool) {
    case 'prompt_user_options':
    case 'replace_in_file':
    case 'delegate_task':
    case 'create_task_list':
      return false;
    default:
      return true;
  }
}

function isCompletedToolCall(
  message: Nullable<Message>
): message is ToolCallMessage & { toolCallId: string } {
  return message?.type === MessageType.TOOL_CALL && message.loading !== true;
}

function isAbsorbableToolCall(
  message: Nullable<Message>
): message is ToolCallMessage & { toolCallId: string } {
  return (
    isCompletedToolCall(message) &&
    message.failure !== true &&
    isCollapsableTool(message.toolCallId)
  );
}

function getCollapsedToolCalls(
  message: ToolCallMessage & {
    toolCallId: string;
  }
): CollapsedToolCalls {
  return message.collapsed ?? { count: 1, tools: { [message.toolCallId]: 1 } };
}

function mergeTotals(
  group: CollapsedToolCalls,
  extra: CollapsedToolCalls
): CollapsedToolCalls {
  const tools: Partial<Record<string, number>> = { ...group.tools };
  entries(extra.tools).forEach(([name, count]) => {
    tools[name] = (tools[name] ?? 0) + (count ?? 0);
  });
  return { count: group.count + extra.count, tools };
}

/**
 * Collapse the message at `index` into the preceding message when both are
 * absorbable tool-call messages, replacing the pair with a single aggregate
 * line ("N tool calls — …"). Messages still loading stay expanded so the
 * spinner and the running tool remain visible. When the predecessor is not
 * absorbable — still loading, failed, non-collapsable, or not a tool call —
 * the message instead absorbs the completed tool calls following it, so
 * calls that complete out of order still end up in one group.
 * Mutates `messages` in place; with an immer draft this still registers as a
 * state update.
 */
export function collapseCompletedToolCalls(
  messages: Message[],
  index: number
): void {
  const message = messages[index];
  if (index === 0 || !isAbsorbableToolCall(message)) return;

  const previous = messages[index - 1];
  const mergesBackward = isAbsorbableToolCall(previous);
  const head = mergesBackward ? previous : message;
  const headIndex = mergesBackward ? index - 1 : index;

  let collapsed = mergesBackward
    ? mergeTotals(
        getCollapsedToolCalls(previous),
        getCollapsedToolCalls(message)
      )
    : getCollapsedToolCalls(message);
  let tail = message;
  let last = index;
  let next = messages[last + 1];
  while (isAbsorbableToolCall(next)) {
    collapsed = mergeTotals(collapsed, getCollapsedToolCalls(next));
    tail = next;
    last++;
    next = messages[last + 1];
  }

  if (headIndex === index && last === index) return;

  messages[headIndex] = {
    type: MessageType.TOOL_CALL,
    id: head.id,
    loading: false,
    toolCallId: tail.toolCallId,
    collapsed,
    content: formatCollapsedToolCalls(collapsed),
  };
  messages.splice(headIndex + 1, last - headIndex);
}

function formatCollapsedToolCalls(collapsed: CollapsedToolCalls): string {
  const summary = entries(collapsed.tools)
    .map(([name, count]) => {
      const summarize = TOOL_COLLAPSE_SUMMARIES[name];
      return summarize ? summarize(count ?? 0) : `${name} ×${count}`;
    })
    .join(', ');

  if (!isNonEmptyString(summary, true)) return '';

  return chalk.dim(capitalize(summary));
}

export function makeDiffMessagePart(
  filePath: string,
  before: string,
  after: string
): DiffMessagePart {
  return {
    ...makeDiffMessagePartFromRows(
      filePath,
      generateSideBySideDiff(before, after),
      { previous: lineCount(before), current: lineCount(after) }
    ),
    oldText: before,
    newText: after,
  };
}

export function makeDiffMessagePartFromRows(
  filePath: string,
  rows: SideBySideDiff[],
  lineCounts: { previous: number; current: number }
): DiffMessagePart {
  return {
    type: MessagePartType.DIFF,
    path: filePath,
    rows,
    lineCounts,
    language: diffLanguageForFile(filePath),
  };
}

export function formatReferencedFiles(input: string): string {
  const re = /@(\S+)/g;
  let match: RegExpExecArray | null;
  let sanitized = input;
  while ((match = re.exec(input)) !== null && isNotNil(match[1])) {
    const path = match[1].replace(/[.,;:!?)\]]+$/, '');
    sanitized = sanitized.replace(match[0], `\`${path}\``);
  }
  return sanitized;
}

export function attachedFilesNote(
  files: FilePath[] | undefined
): string | undefined {
  if (!isNonEmptyArray(files)) return undefined;
  return chalk.dim(`📎 ${describeAttachedFiles(files).join(', ')}`);
}

function describeAttachedFiles(files: FilePath[]): string[] {
  const mentioned = new Map<FilePath, number>();
  for (const file of files) mentioned.set(file, (mentioned.get(file) ?? 0) + 1);
  return [...mentioned.entries()].map(([file, mentions]) =>
    mentions > 1 ? dirname(file) : basename(file)
  );
}
