import { entries, isNonEmptyString, isNotNil } from '@vxti/typed';
import chalk from 'chalk';
import { type ToolIdentifier } from '../agent/tools';
import {
  type CollapsedToolCalls,
  type GenericMessage,
  type Message,
  MessageType,
} from '../types/messages';
import { capitalize } from './string-utils';

/** Human-readable summaries for collapsed tool-call listings, keyed by the
 *  tool's internal name. Tools without an entry fall back to `name ×count`. */
const TOOL_COLLAPSE_SUMMARIES: Partial<
  Record<ToolIdentifier, (count: number) => string>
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
};

function isCollapsableTool(tool: ToolIdentifier) {
  switch (tool) {
    case 'prompt_user_options':
    case 'replace_in_file':
    case 'delegate_task':
      return false;
    default:
      return true;
  }
}

function isCompletedToolCall(
  message: Message | undefined
): message is GenericMessage & { toolCall: string } {
  return (
    message?.type === MessageType.GENERIC &&
    isNotNil(message.toolCall) &&
    message.loading !== true
  );
}

/**
 * Collapse the message at `index` into the preceding message when both are
 * completed tool-call messages, replacing the pair with a single aggregate
 * line ("N tool calls — …"). Messages still loading stay expanded so the
 * spinner and the running tool remain visible. Mutates `messages` in place;
 * with an immer draft this still registers as a state update.
 */
export function collapseCompletedToolCalls(
  messages: Message[],
  index: number
): void {
  const message = messages[index];
  if (index === 0 || !isCompletedToolCall(message)) return;

  const previous = messages[index - 1];
  if (!isCompletedToolCall(previous) || !isCollapsableTool(previous.toolCall)) {
    return;
  }

  const failure = previous.failure === true || message.failure === true;

  if (failure || !isCollapsableTool(message.toolCall)) return;

  const prevCall = previous.toolCall;
  const msgCall = message.toolCall;

  const tools: Record<string, number> = {
    ...(previous.collapsed?.tools ?? { [prevCall]: 1 }),
  };
  tools[msgCall] = (tools[msgCall] ?? 0) + 1;
  const count = (previous.collapsed?.count ?? 1) + 1;

  const collapsed: CollapsedToolCalls = { count, tools };
  messages[index - 1] = {
    type: MessageType.GENERIC,
    id: previous.id,
    loading: false,
    toolCall: msgCall,
    collapsed,
    content: formatCollapsedToolCalls(collapsed),
  };
  messages.splice(index, 1);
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
