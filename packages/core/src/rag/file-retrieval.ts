import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { isEmptyArray, isNil, isNotNil, type Nullable } from '@vxti/typed';
import { escapeRegExp } from 'lodash-es';
import MiniSearch from 'minisearch';
import {
  detectLineEnding,
  LINE_BREAK,
  type FilePath,
} from '@eccentric-agent/utils';

const CHUNK_SIZE = 40;
const CHUNK_OVERLAP = 10;
const MAX_CHUNKS_PER_FILE = 5;
const MAX_OUTPUT_LENGTH = 8000;
const MAX_FILE_BYTES = 512 * 1024; // 512 KB
const MAX_LINE_LENGTH = 2000;

// Token charset mirrors the UI's file-suggestion pattern; the lookbehind
// keeps emails like luca@example.com from counting as mentions.
const MENTION_PATTERN = /(?<![\w@])@([\w./_-]+)/g;
const TRAILING_PUNCTUATION_PATTERN = /[.,;:!?)\]]+$/;
const MENTION_BOUNDARY_PATTERN = String.raw`(?<![\w./_-])(?:%s)(?![\w./_-])`;

const CONTEXT_HEADER = [
  '<attached-file-context>',
  "Auto-attached excerpts from files referenced in the request, selected by keyword relevance, with files that match nothing contributing their opening lines instead. This block is not part of the user's written message. Excerpts are a point-in-time snapshot: rely on them for what they show, and re-read the file only when you need content they do not cover or you have reason to believe it changed since.",
].join('\n');
const CONTEXT_CLOSE = '\n</attached-file-context>';

interface Chunk {
  id: string;
  // 1-based, end-inclusive line numbers into the owning file.
  start: number;
  end: number;
}

interface IndexedFile {
  filePath: string;
  mtimeMs: number;
  lineEnding: string;
  lines: string[];
  chunks: Chunk[];
  index: MiniSearch<Chunk>;
}

interface ChunkMatch {
  entry: IndexedFile;
  chunk: Chunk;
  score: number;
}

interface LineSpan {
  entry: IndexedFile;
  // 1-based, end-inclusive line numbers into entry's file.
  start: number;
  end: number;
}

export type FileSnippet = string & {};

const INDEXED_FILE_CACHE_LIMIT = 256;
type CacheKey = string;
const indexedFileCache = new Map<CacheKey, IndexedFile>();

export function resetFileExcerptCache(): void {
  indexedFileCache.clear();
}

export function extractMentionedPaths(input: string): FilePath[] {
  const seen = new Set<string>();
  const paths: FilePath[] = [];

  for (const match of input.matchAll(MENTION_PATTERN)) {
    const mentionToken = match[1];
    if (isNil(mentionToken)) continue;

    const mention = mentionToken.replace(TRAILING_PUNCTUATION_PATTERN, '');
    if (mention.length === 0 || seen.has(mention)) continue;

    seen.add(mention);
    paths.push(mention);
  }

  return paths;
}

export async function retrieveFileExcerpts(
  paths: FilePath[],
  query: string,
  cwd: string
): Promise<Nullable<FileSnippet>> {
  const uniquePaths = Array.from(new Set(paths));
  const queryWithoutMentions = queryWithoutMentionTokens(query, uniquePaths);
  const searchQuery = appendBasenameBoostTerms(
    queryWithoutMentions,
    uniquePaths
  );
  const indexedFiles = (
    await Promise.all(
      uniquePaths.map(filePath => loadIndexedFile(filePath, cwd))
    )
  ).filter((entry): entry is IndexedFile => isNotNil(entry));

  const chunkMatches = selectChunkMatches(indexedFiles, searchQuery);
  if (isEmptyArray(chunkMatches)) return undefined;

  return formatExcerpts(mergeAdjacentLineSpans(chunkMatches));
}

function selectChunkMatches(
  indexedFiles: IndexedFile[],
  query: string
): ChunkMatch[] {
  const selected: ChunkMatch[] = [];
  const zeroMatchEntries: IndexedFile[] = [];

  indexedFiles.forEach(entry => {
    const chunkById = new Map(entry.chunks.map(chunk => [chunk.id, chunk]));

    const matches: ChunkMatch[] = [];
    entry.index.search(query).forEach(result => {
      const chunk = chunkById.get(result.id as string);
      if (result.score <= 0 || isNil(chunk)) return;

      matches.push({ entry, chunk, score: result.score });
    });

    if (isEmptyArray(matches)) {
      zeroMatchEntries.push(entry);
      return;
    }

    selected.push(...matches.slice(0, MAX_CHUNKS_PER_FILE));
  });

  zeroMatchEntries.forEach(entry => {
    const head = entry.chunks[0];
    if (isNotNil(head)) selected.push({ entry, chunk: head, score: -Infinity });
  });

  // Stable sort: real matches keep their score order and head fallbacks keep
  // their mention order behind them.
  selected.sort((a, b) => b.score - a.score);
  return selected;
}

function queryWithoutMentionTokens(query: string, paths: string[]): string {
  if (isEmptyArray(paths)) return query;

  const mentions = paths.map(escapeRegExp).sort((a, b) => b.length - a.length);
  const mentionPattern = new RegExp(
    MENTION_BOUNDARY_PATTERN.replace('%s', mentions.join('|')),
    'g'
  );
  const queryWithoutMentions = query.replace(mentionPattern, ' ');
  return queryWithoutMentions.trim().length === 0
    ? query
    : queryWithoutMentions;
}

function appendBasenameBoostTerms(query: string, paths: string[]): string {
  if (isEmptyArray(paths)) return query;

  const stems = new Set<string>();
  paths.forEach(mention => {
    const base = path.basename(mention);
    const stem = base.replace(/\.[^.]*$/, '');
    stems.add(stem.length === 0 ? base : stem);
  });

  return `${query} ${Array.from(stems).join(' ')}`;
}

async function loadIndexedFile(
  filePath: string,
  cwd: string
): Promise<IndexedFile | undefined> {
  const absolute = path.resolve(cwd, filePath);
  const key = toCacheKey(cwd, absolute);
  try {
    const stats = await fs.stat(absolute);
    const cached = indexedFileCache.get(key);
    if (isNotNil(cached) && cached.mtimeMs === stats.mtimeMs) {
      return cacheIndexedFile(key, cached);
    }
    if (stats.size > MAX_FILE_BYTES) {
      return cacheIndexedFile(
        key,
        emptyIndexedFile(cwd, absolute, stats.mtimeMs)
      );
    }
    const content = await fs.readFile(absolute, 'utf8');
    if (isBinaryLike(content)) {
      return cacheIndexedFile(
        key,
        emptyIndexedFile(cwd, absolute, stats.mtimeMs)
      );
    }
    return cacheIndexedFile(
      key,
      buildIndexedFile(cwd, absolute, content, stats.mtimeMs)
    );
  } catch {
    // Unreadable, missing, or deleted-since-cached files are silently skipped.
    indexedFileCache.delete(key);
    return undefined;
  }
}

function toCacheKey(cwd: string, absolute: string): CacheKey {
  return `${cwd}\u0000${absolute}`;
}

function cacheIndexedFile(key: CacheKey, entry: IndexedFile): IndexedFile {
  if (
    indexedFileCache.size >= INDEXED_FILE_CACHE_LIMIT &&
    !indexedFileCache.has(key)
  ) {
    // Map iterates in insertion order, so the first key is the least recently
    // used entry; reinserting on access keeps hot entries alive.
    const oldest = indexedFileCache.keys().next().value;
    if (isNotNil(oldest)) indexedFileCache.delete(oldest);
  }
  // Map.set keeps an existing key's original position, so delete first to
  // move the entry to the back; the first key is then the least recently used.
  indexedFileCache.delete(key);
  indexedFileCache.set(key, entry);
  return entry;
}

function buildIndexedFile(
  cwd: string,
  absolute: string,
  content: string,
  mtimeMs: number
): IndexedFile {
  const filePath = path.relative(cwd, absolute);
  const lineEnding = detectLineEnding(content);
  const lines = splitLines(content);
  const chunks = computeChunkLineRanges(filePath, lines.length);
  const index = new MiniSearch<Chunk>({
    fields: ['text'],
    storeFields: [],
    extractField: (chunk, fieldName) =>
      fieldName === 'text'
        ? chunkText(lines, chunk, lineEnding)
        : chunk[fieldName as keyof Chunk],
  });
  index.addAll(chunks);
  return { filePath, mtimeMs, lineEnding, lines, chunks, index };
}

function emptyIndexedFile(
  cwd: string,
  absolute: string,
  mtimeMs: number
): IndexedFile {
  return {
    filePath: path.relative(cwd, absolute),
    mtimeMs,
    lineEnding: LINE_BREAK.source,
    lines: [],
    chunks: [],
    index: new MiniSearch<Chunk>({ fields: ['text'], storeFields: [] }),
  };
}

function computeChunkLineRanges(filePath: string, lineCount: number): Chunk[] {
  const chunks: Chunk[] = [];

  for (let start = 0; start < lineCount; start += CHUNK_SIZE - CHUNK_OVERLAP) {
    const end = Math.min(start + CHUNK_SIZE, lineCount);
    chunks.push({
      id: `${filePath}:${start + 1}-${end}`,
      start: start + 1,
      end,
    });
    if (end === lineCount) break;
  }

  return chunks;
}

function chunkText(lines: string[], chunk: Chunk, lineEnding: string): string {
  return lines.slice(chunk.start - 1, chunk.end).join(lineEnding);
}

function splitLines(content: string): string[] {
  const lines = content.split(LINE_BREAK);
  // A trailing line break ends the last line rather than starting a new,
  // empty one; '' itself has no lines at all.
  return lines.at(-1) === '' ? lines.slice(0, -1) : lines;
}

function isBinaryLike(content: string): boolean {
  // NUL bytes and very long lines come from binary or minified files,
  // whose excerpts would be unusable in a prompt.
  return content.includes('\0') || hasOverlongLine(content);
}

function hasOverlongLine(content: string): boolean {
  let start = 0;
  while (start < content.length) {
    const lineEnd = content.indexOf('\n', start);
    const end = lineEnd === -1 ? content.length : lineEnd;
    if (end - start > MAX_LINE_LENGTH) return true;
    if (lineEnd === -1) break;
    start = lineEnd + 1;
  }
  return false;
}

function mergeAdjacentLineSpans(chunkMatches: ChunkMatch[]): LineSpan[] {
  const chunksByFile = new Map<IndexedFile, Chunk[]>();
  for (const match of chunkMatches) {
    const chunks = chunksByFile.get(match.entry);
    if (isNil(chunks)) chunksByFile.set(match.entry, [match.chunk]);
    else chunks.push(match.chunk);
  }

  const spans: LineSpan[] = [];
  for (const [entry, chunks] of chunksByFile) {
    chunks.sort((a, b) => a.start - b.start);
    let currentSpan: LineSpan | undefined;
    for (const chunk of chunks) {
      if (isNotNil(currentSpan) && chunk.start <= currentSpan.end + 1) {
        currentSpan.end = Math.max(currentSpan.end, chunk.end);
      } else {
        currentSpan = { entry, start: chunk.start, end: chunk.end };
        spans.push(currentSpan);
      }
    }
  }
  return spans;
}

function formatExcerpts(spans: LineSpan[]): string | undefined {
  let output = CONTEXT_HEADER;
  let hasAttachedExcerpt = false;

  for (const span of spans) {
    const excerptBlock = `\n\n${formatSpan(span)}`;
    if (
      output.length + excerptBlock.length + CONTEXT_CLOSE.length >
      MAX_OUTPUT_LENGTH
    ) {
      break;
    }
    output += excerptBlock;
    hasAttachedExcerpt = true;
  }

  return hasAttachedExcerpt ? `${output}${CONTEXT_CLOSE}` : undefined;
}

function formatSpan(span: LineSpan): string {
  const lineNumberWidth = String(span.end).length;
  const numberedLines = span.entry.lines
    .slice(span.start - 1, span.end)
    .map(
      (line, index) =>
        `${String(span.start + index).padStart(lineNumberWidth)}\t${line}`
    )
    .join('\n');

  return `${span.entry.filePath} (lines ${span.start}-${span.end}):\n${numberedLines}`;
}
