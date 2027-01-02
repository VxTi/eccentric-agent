import { describe, expect, it } from 'vitest';
import type { FilePath } from './fs';
import {
  type Message,
  MessagePartType,
  MessageType,
  type ToolCallMessage,
} from './types/messages';
import {
  attachedFilesNote,
  collapseCompletedToolCalls,
  makeDiffMessagePart,
  makeDiffMessagePartFromRows,
} from './message-utils';
import type { SideBySideDiff } from './diff-utils';
import { toolMessage } from './__testutils__/message-fixtures';

describe('collapseCompletedToolCalls', () => {
  it('collapses two consecutive completed tool calls into one aggregate message', () => {
    const messages: Message[] = [
      { id: 'u1', type: MessageType.USER, content: 'hi' },
      toolMessage('a', 'read_file'),
    ];

    messages.push(toolMessage('b', 'read_file'));
    collapseCompletedToolCalls(messages, messages.length - 1);

    expect(messages).toHaveLength(2);
    const collapsed = messages[1] as ToolCallMessage;
    expect(collapsed.id).toBe('a');
    expect(collapsed.loading).toBe(false);
    expect(collapsed.collapsed?.count).toBe(2);
    expect(collapsed.collapsed?.tools).toEqual({ read_file: 2 });
    expect(collapsed.content).toContain('Read 2 files');
  });

  it('keeps a loading tool call expanded until it completes, then collapses it', () => {
    const messages: Message[] = [toolMessage('a', 'grep')];

    messages.push(toolMessage('b', 'grep', { loading: true }));
    collapseCompletedToolCalls(messages, messages.length - 1);
    expect(messages).toHaveLength(2);
    expect((messages[1] as ToolCallMessage).loading).toBe(true);

    messages[1] = toolMessage('b', 'grep');
    collapseCompletedToolCalls(messages, 1);
    expect(messages).toHaveLength(1);
    const collapsed = messages[0] as ToolCallMessage;
    expect(collapsed.collapsed?.count).toBe(2);
    expect(collapsed.content).toContain('Looked for 2 patterns');
  });

  it('absorbs a completed successor when the previous tool call is still loading', () => {
    const messages: Message[] = [
      { id: 'u1', type: MessageType.USER, content: 'hi' },
      toolMessage('a', 'grep', { loading: true }),
      toolMessage('b', 'grep'),
    ];
    collapseCompletedToolCalls(messages, 2); // skipped: a still loading

    messages[1] = toolMessage('a', 'grep'); // a completes
    collapseCompletedToolCalls(messages, 1);

    expect(messages).toHaveLength(2);
    const collapsed = messages[1];
    expect(collapsed.collapsed?.count).toBe(2);
    expect(collapsed.collapsed?.tools).toEqual({ grep: 2 });
  });

  it('consolidates a late tool call that finished after the calls it precedes', () => {
    const messages: Message[] = [
      { id: 'u1', type: MessageType.USER, content: 'hi' },
      toolMessage('a', 'grep', { loading: true }),
      toolMessage('b', 'shell', { loading: true }),
      toolMessage('c', 'shell', { loading: true }),
    ];
    messages[2] = toolMessage('b', 'shell');
    collapseCompletedToolCalls(messages, 2); // skipped: a still loading
    messages[3] = toolMessage('c', 'shell');
    collapseCompletedToolCalls(messages, 3); // b + c → group of 2
    messages[1] = toolMessage('a', 'grep');
    collapseCompletedToolCalls(messages, 1); // a must join the group in front of it

    expect(messages).toHaveLength(2);
    const collapsed = messages[1];
    expect(collapsed.collapsed?.count).toBe(3);
    expect(collapsed.collapsed?.tools).toEqual({ grep: 1, shell: 2 });
  });

  it('consolidates a group stranded behind a loading tool call', () => {
    const messages: Message[] = [
      toolMessage('a', 'read_file'),
      toolMessage('b', 'read_file'),
    ];
    collapseCompletedToolCalls(messages, 1); // first group: 2 tool calls
    messages.push(toolMessage('c', 'grep', { loading: true }));
    collapseCompletedToolCalls(messages, 1); // skipped: c still loading
    messages.push(toolMessage('d', 'grep'));
    collapseCompletedToolCalls(messages, 2); // skipped: previous c still loading
    messages.push(toolMessage('e', 'shell'));
    collapseCompletedToolCalls(messages, 3); // e + d → second group of 2
    messages[1] = toolMessage('c', 'grep'); // c completes
    collapseCompletedToolCalls(messages, 1);

    expect(messages).toHaveLength(1);
    const collapsed = messages[0] as ToolCallMessage;
    expect(collapsed.id).toBe('a');
    expect(collapsed.collapsed?.count).toBe(5);
    expect(collapsed.collapsed?.tools).toEqual({
      read_file: 2,
      grep: 2,
      shell: 1,
    });
    expect(collapsed.content).toContain('Read 2 files');
    expect(collapsed.content).toContain('looked for 2 patterns');
    expect(collapsed.content).toContain('ran 1 command');
  });

  it('stops consolidating at a failed tool call', () => {
    const messages: Message[] = [
      toolMessage('a', 'read_file'),
      toolMessage('b', 'read_file'),
    ];
    collapseCompletedToolCalls(messages, 1); // first group: 2 tool calls
    messages.push(toolMessage('c', 'grep', { loading: true }));
    collapseCompletedToolCalls(messages, 1); // skipped: c still loading
    messages.push(toolMessage('d', 'shell', { failure: true }));
    collapseCompletedToolCalls(messages, 2); // skipped: previous c still loading
    messages.push(toolMessage('e', 'shell'));
    collapseCompletedToolCalls(messages, 3); // skipped: previous d failed
    messages[1] = toolMessage('c', 'grep'); // c completes
    collapseCompletedToolCalls(messages, 1);

    expect(messages).toHaveLength(3);
    expect((messages[0] as ToolCallMessage).collapsed?.count).toBe(3);
    expect(messages[1]).toMatchObject({ id: 'd', failure: true });
    expect(messages[2]).toMatchObject({ id: 'e' });
  });

  it('stops consolidating at a non-collapsable tool call', () => {
    const messages: Message[] = [
      toolMessage('a', 'read_file'),
      toolMessage('b', 'read_file'),
    ];
    collapseCompletedToolCalls(messages, 1); // first group: 2 tool calls
    messages.push(toolMessage('c', 'grep', { loading: true }));
    collapseCompletedToolCalls(messages, 1); // skipped: c still loading
    messages.push(toolMessage('d', 'prompt_user_options'));
    collapseCompletedToolCalls(messages, 2); // skipped: previous c still loading
    messages.push(toolMessage('e', 'shell'));
    collapseCompletedToolCalls(messages, 3); // skipped: d not collapsable
    messages[1] = toolMessage('c', 'grep'); // c completes
    collapseCompletedToolCalls(messages, 1);

    expect(messages).toHaveLength(3);
    expect((messages[0] as ToolCallMessage).collapsed?.count).toBe(3);
    expect(messages[1]).toMatchObject({
      id: 'd',
      toolCallId: 'prompt_user_options',
    });
    expect(messages[2]).toMatchObject({ id: 'e' });
  });

  it('stops consolidating at a non-tool message', () => {
    const messages: Message[] = [
      toolMessage('a', 'read_file'),
      toolMessage('b', 'read_file'),
    ];
    collapseCompletedToolCalls(messages, 1); // first group: 2 tool calls
    messages.push(toolMessage('c', 'grep', { loading: true }));
    collapseCompletedToolCalls(messages, 1); // skipped: c still loading
    messages.push({ id: 'as1', type: MessageType.ASSISTANT, content: 'text' });
    messages.push(toolMessage('e', 'shell'));
    collapseCompletedToolCalls(messages, 3); // skipped: previous not a tool call
    messages[1] = toolMessage('c', 'grep'); // c completes
    collapseCompletedToolCalls(messages, 1);

    expect(messages).toHaveLength(3);
    expect((messages[0] as ToolCallMessage).collapsed?.count).toBe(3);
    expect(messages[1]).toMatchObject({
      id: 'as1',
      type: MessageType.ASSISTANT,
    });
    expect(messages[2]).toMatchObject({ id: 'e' });
  });

  it('does not collapse across a non-tool message', () => {
    const messages: Message[] = [
      toolMessage('a', 'read_file'),
      { id: 'as1', type: MessageType.ASSISTANT, content: 'some text' },
    ];

    messages.push(toolMessage('b', 'read_file'));
    collapseCompletedToolCalls(messages, messages.length - 1);

    expect(messages).toHaveLength(3);
    expect(messages[2]).toMatchObject({
      id: 'b',
      toolCallId: 'read_file',
    });
  });

  it('uses the summary phrase for tools that have one', () => {
    const messages: Message[] = [toolMessage('a', 'web_fetch')];

    messages.push(toolMessage('b', 'web_fetch'));
    collapseCompletedToolCalls(messages, messages.length - 1);

    const collapsed = messages.at(-1) as ToolCallMessage;
    expect(collapsed.collapsed?.tools).toEqual({ web_fetch: 2 });
    expect(collapsed.content).toContain('Read 2 webpages');
  });

  it('falls back to a name ×count summary for tools without a phrase', () => {
    const messages: Message[] = [toolMessage('a', 'mystery_tool')];

    messages.push(toolMessage('b', 'mystery_tool'));
    collapseCompletedToolCalls(messages, messages.length - 1);

    const collapsed = messages.at(-1) as ToolCallMessage;
    expect(collapsed.collapsed?.tools).toEqual({ mystery_tool: 2 });
    expect(collapsed.content).toContain('Mystery_tool ×2');
  });

  it('grows an existing collapsed group', () => {
    const messages: Message[] = [toolMessage('a', 'read_file')];

    messages.push(toolMessage('b', 'grep'));
    collapseCompletedToolCalls(messages, messages.length - 1);
    messages.push(toolMessage('c', 'read_file'));
    collapseCompletedToolCalls(messages, messages.length - 1);

    const collapsed = messages.at(-1) as ToolCallMessage;
    expect(collapsed.collapsed).toMatchObject({
      count: 3,
      tools: { read_file: 2, grep: 1 },
    });
  });

  it('does not grow a group whose latest tool call is not collapsable', () => {
    const messages: Message[] = [toolMessage('a', 'read_file')];

    messages.push(toolMessage('b', 'prompt_user_options'));
    collapseCompletedToolCalls(messages, 1);
    messages.push(toolMessage('c', 'read_file'));
    collapseCompletedToolCalls(messages, 2);

    expect(messages).toHaveLength(3);
    expect(messages[1]).toMatchObject({
      id: 'b',
      toolCallId: 'prompt_user_options',
    });
  });

  it('does not collapse when either message reports a failure', () => {
    const previousFailure: Message[] = [
      toolMessage('a', 'read_file', { failure: true }),
      toolMessage('b', 'read_file'),
    ];
    collapseCompletedToolCalls(previousFailure, 1);
    expect(previousFailure).toHaveLength(2);

    const ownFailure: Message[] = [
      toolMessage('a', 'read_file'),
      toolMessage('b', 'read_file', { failure: true }),
    ];
    collapseCompletedToolCalls(ownFailure, 1);
    expect(ownFailure).toHaveLength(2);
  });

  it('leaves the first message of a list untouched', () => {
    const messages: Message[] = [toolMessage('a', 'read_file')];

    collapseCompletedToolCalls(messages, 0);

    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ id: 'a', toolCallId: 'read_file' });
  });
});

describe('makeDiffMessagePart', () => {
  it('builds a diff part with rows, line counts and the file language', () => {
    const part = makeDiffMessagePart(
      'src/index.ts',
      'const a = 1;\nconst b = 2;',
      'const a = 1;\nconst b = 3;'
    );

    expect(part.type).toBe(MessagePartType.DIFF);
    expect(part.path).toBe('src/index.ts');
    expect(part.language).toBe('ts');
    expect(part.lineCounts).toEqual({ previous: 2, current: 2 });
    expect(part.rows.length).toBeGreaterThan(0);
  });

  it('carries the raw contents the diff was computed from', () => {
    const part = makeDiffMessagePart(
      'src/index.ts',
      'const a = 1;',
      'const a = 2;'
    );

    expect(part.oldText).toBe('const a = 1;');
    expect(part.newText).toBe('const a = 2;');
  });

  it('omits the language for files without a supported extension', () => {
    const part = makeDiffMessagePart('notes.notalanguage', 'a', 'b');

    expect(part.language).toBeUndefined();
  });
});

describe('makeDiffMessagePartFromRows', () => {
  it('wraps pre-computed rows with the file language and the given counts', () => {
    const rows: SideBySideDiff[] = [
      [
        { value: 'old', removed: true, lineNumberOriginal: 1 },
        { value: 'new', added: true, lineNumberModified: 1 },
      ],
    ];

    const part = makeDiffMessagePartFromRows('src/index.ts', rows, {
      previous: 1,
      current: 1,
    });

    expect(part).toEqual({
      type: MessagePartType.DIFF,
      path: 'src/index.ts',
      rows,
      lineCounts: { previous: 1, current: 1 },
      language: 'ts',
    });
  });
});

describe('attachedFilesNote', () => {
  it('lists unique attached files by name only', () => {
    expect(
      attachedFilesNote(['notes.md', 'src/index.ts'] as FilePath[])
    ).toContain('notes.md, index.ts');
    expect(
      attachedFilesNote(['notes.md', 'src/index.ts'] as FilePath[])
    ).not.toContain('src/index.ts');
  });

  it('mentions a file listed more than once by its base-dir path only', () => {
    const note = attachedFilesNote([
      'src/a.ts',
      'src/a.ts',
      'notes.md',
    ] as FilePath[]);
    expect(note).toContain('src, notes.md');
    expect(note).not.toContain('a.ts');
    expect(note).not.toContain('src, src');
  });

  it('is undefined without attached files', () => {
    expect(attachedFilesNote(undefined)).toBeUndefined();
    expect(attachedFilesNote([])).toBeUndefined();
  });
});
