import { clamp } from 'lodash-es';
import type { z } from 'zod';
import type { textEditSchema, workspaceEditSchema } from '../../lsp';

export type TextEdit = z.infer<typeof textEditSchema>;
export type WorkspaceEdit = z.infer<typeof workspaceEditSchema>;

export interface AppliedEdit {
  uri: string;
  editCount: number;
}

interface Position {
  line: number;
  character: number;
}

interface PreparedEdit {
  start: number;
  end: number;
  newText: string;
  order: number;
}

/**
 * Applies LSP `TextEdit`s (0-based ranges) to `text`. Positions are clamped to
 * the text bounds, edits are applied from the end of the document backwards so
 * earlier offsets stay valid, and edits sharing a start offset apply in reverse
 * array order.
 */
export function applyTextEdits(
  text: string,
  edits: readonly TextEdit[]
): string {
  const spans = lineSpans(text);

  const prepared = edits.map((edit, order) => prepareEdit(edit, order, spans));
  prepared.sort((a, b) => {
    const byStart = b.start - a.start;
    if (byStart !== 0) return byStart;
    return b.order - a.order;
  });

  let result = text;
  for (const { start, end, newText } of prepared) {
    if (start > end) continue;
    result = result.slice(0, start) + newText + result.slice(end);
  }
  return result;
}

/**
 * Applies an LSP `WorkspaceEdit` — either its `changes` map or its
 * `documentChanges` array, or both — by reading, patching and writing each
 * touched document. Returns the touched uris in first-encounter order with the
 * number of edits applied to each.
 */
export function applyWorkspaceEdit(
  edit: WorkspaceEdit,
  readText: (uri: string) => string,
  writeText: (uri: string, text: string) => void
): AppliedEdit[] {
  const byUri = new Map<string, TextEdit[]>();
  for (const [uri, edits] of Object.entries(edit.changes ?? {})) {
    appendEdits(byUri, uri, edits);
  }
  for (const { textDocument, edits } of edit.documentChanges ?? []) {
    appendEdits(byUri, textDocument.uri, edits);
  }

  const applied: AppliedEdit[] = [];
  for (const [uri, edits] of byUri) {
    writeText(uri, applyTextEdits(readText(uri), edits));
    applied.push({ uri, editCount: edits.length });
  }
  return applied;
}

function prepareEdit(
  edit: TextEdit,
  order: number,
  spans: readonly LineSpan[]
): PreparedEdit {
  const start = offsetAt(edit.range.start, spans);
  const end = offsetAt(edit.range.end, spans);
  return { start, end, newText: edit.newText, order };
}

function offsetAt(position: Position, spans: readonly LineSpan[]): number {
  const line = clamp(Math.floor(position.line), 0, spans.length - 1);
  const span = spans[line] ?? { start: 0, end: 0 };
  const character = clamp(
    Math.floor(position.character),
    0,
    Math.max(span.end - span.start, 0)
  );
  return span.start + character;
}

interface LineSpan {
  start: number;
  end: number;
}

function lineSpans(text: string): LineSpan[] {
  const spans: LineSpan[] = [];
  let start = 0;
  for (let index = 0; index <= text.length; index++) {
    if (index === text.length || text[index] === '\n') {
      spans.push({ start, end: index });
      start = index + 1;
    }
  }
  return spans;
}

function appendEdits(
  byUri: Map<string, TextEdit[]>,
  uri: string,
  edits: readonly TextEdit[]
): void {
  const existing = byUri.get(uri) ?? [];
  existing.push(...edits);
  byUri.set(uri, existing);
}
