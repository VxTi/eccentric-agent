import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { isNil } from '@vxti/typed';
import MiniSearch from 'minisearch';
import { type FilePath } from '../../types/types';
import { detectLineEnding, LINE_BREAK } from '../../utils/string-utils';

const CHUNK_SIZE = 40;
const CHUNK_OVERLAP = 10;
const MAX_CHUNKS = 5;
const MAX_OUTPUT_LENGTH = 8000;

const MENTION_PATTERN = /@(\S+)/g;
const TRAILING_PUNCTUATION = /[.,;:!?)\]]+$/;

const CONTEXT_HEADER = [
  '<attached-file-context>',
  "Auto-attached excerpts from files referenced in the request, selected by keyword relevance. This block is not part of the user's written message. Excerpts are a point-in-time snapshot; re-read the file for current contents or for anything not shown.",
].join('\n');
const CONTEXT_CLOSE = '\n</attached-file-context>';

interface Chunk {
  id: string;
  filePath: string;
  start: number;
  end: number;
  lines: string[];
  text: string;
}

export function extractMentionedPaths(input: string): string[] {
  const seen = new Set<string>();
  const paths: string[] = [];

  for (const match of input.matchAll(MENTION_PATTERN)) {
    const token = match[1];
    if (isNil(token)) continue;

    const mentioned = token.replace(TRAILING_PUNCTUATION, '');
    if (mentioned.length === 0 || seen.has(mentioned)) continue;

    seen.add(mentioned);
    paths.push(mentioned);
  }

  return paths;
}

export async function retrieveFileExcerpts(
  paths: FilePath[],
  query: string,
  cwd: string
): Promise<string | undefined> {
  const chunks = (await Promise.all(paths.map(p => readChunks(p, cwd)))).flat();
  if (chunks.length === 0) return undefined;

  const index = new MiniSearch<Chunk>({ fields: ['text'] });
  index.addAll(chunks);

  const chunkById = new Map(chunks.map(chunk => [chunk.id, chunk]));
  const selected: Chunk[] = [];
  const results = index.search(query) as readonly {
    id: string;
    score: number;
  }[];

  for (const result of results) {
    if (result.score <= 0) continue;

    const chunk = chunkById.get(result.id);
    if (isNil(chunk)) continue;

    selected.push(chunk);
    if (selected.length === MAX_CHUNKS) break;
  }

  if (selected.length === 0) return undefined;

  return formatExcerpts(selected);
}

async function readChunks(filePath: string, cwd: string): Promise<Chunk[]> {
  const absolute = path.resolve(cwd, filePath);
  try {
    const content = await fs.readFile(absolute, 'utf8');
    return chunksOf(path.relative(cwd, absolute), content);
  } catch {
    // Unreadable or missing files are silently skipped.
    return [];
  }
}

function chunksOf(filePath: string, content: string): Chunk[] {
  const eol = detectLineEnding(content);
  const lines = content.split(LINE_BREAK);
  const chunks: Chunk[] = [];

  for (
    let start = 0;
    start < lines.length;
    start += CHUNK_SIZE - CHUNK_OVERLAP
  ) {
    const end = Math.min(start + CHUNK_SIZE, lines.length);
    const chunkLines = lines.slice(start, end);
    chunks.push({
      id: `${filePath}:${start + 1}-${end}`,
      filePath,
      start: start + 1,
      end,
      lines: chunkLines,
      text: chunkLines.join(eol),
    });
    if (end === lines.length) break;
  }

  return chunks;
}

function formatExcerpts(chunks: readonly Chunk[]): string {
  let output = CONTEXT_HEADER;

  for (const chunk of chunks) {
    const block = `\n\n${formatChunk(chunk)}`;
    if (
      output.length + block.length + CONTEXT_CLOSE.length >
      MAX_OUTPUT_LENGTH
    ) {
      break;
    }
    output += block;
  }

  return `${output}${CONTEXT_CLOSE}`;
}

function formatChunk(chunk: Chunk): string {
  const width = String(chunk.end).length;
  const numbered = chunk.lines
    .map(
      (line, index) => `${String(chunk.start + index).padStart(width)}\t${line}`
    )
    .join('\n');

  return `${chunk.filePath} (lines ${chunk.start}-${chunk.end}):\n${numbered}`;
}
