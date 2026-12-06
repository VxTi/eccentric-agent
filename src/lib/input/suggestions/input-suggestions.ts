import type { Agent } from '../../agent/agent';
import { isEmptyString, isNil, isNotNil, type Nullable } from '@vxti/typed';
import { ConfigKey } from '../../agent/agent-base';
import { getCommandSuggestions } from './commands';
import { type Suggestion, type Suggestions, SuggestionType } from './types';
import { createHash } from 'node:crypto';
import fs from 'node:fs';

// Match the '@<partial path>' token immediately before the cursor. The path
// chars include '/' so typing into a nested path keeps the suggestions open,
// and the query may be empty so a bare '@' lists everything.
const FILE_SUGGESTION_PATTERN = /(?:[\s\[\]()]|^)@([\w./_-]*)$/;
// Match a leading '/<partial command>'. The query may be empty so a bare '/'
// lists every command, and '-' is allowed for names like 'system-prompt'.
const COMMAND_PATTERN = /^\/([\w-]*)$/;
const MAX_SHOWN_SUGGESTIONS = 200;
// The glob walks the whole tree, so results are cached briefly and reused
// across keystrokes; new or deleted files appear within this window.
const FILE_LIST_TTL_MS = 2_000;

interface FileListCache {
  key: string;
  files: Suggestion[];
  expiresAt: number;
}

// An in-flight directory walk; concurrent lookups for the same key share it
// instead of each triggering their own glob.
interface FileListLoad {
  key: string;
  files: Promise<Nullable<FileListCache>>;
}

// Identical queries against an unchanged file list reuse the previous result
// object, so React skips the re-render instead of churning on new identity.
interface LastFileSuggestions {
  query: string;
  source: FileListCache;
  result: Suggestions;
}

let fileListCache: Nullable<FileListCache>;
let fileListLoad: FileListLoad | undefined;
let lastFileSuggestions: LastFileSuggestions | undefined;

export function getInputSuggestions(
  input: string,
  cursorOffset: number,
  agent: Agent
): Promise<Nullable<Suggestions>> {
  return resolveSuggestions(input.slice(0, cursorOffset), agent);
}

// Cheap synchronous check so callers can skip the async pipeline (and its
// debounce) entirely when no '@' or '/' token precedes the cursor.
export function hasSuggestionQuery(preCursorInput: string): boolean {
  return (
    isNotNil(matchQuery(FILE_SUGGESTION_PATTERN, preCursorInput)) ||
    isNotNil(matchQuery(COMMAND_PATTERN, preCursorInput))
  );
}

async function resolveSuggestions(
  preCursorInput: string,
  agent: Agent
): Promise<Nullable<Suggestions>> {
  const fileSuggestions = await resolveFileSuggestions(preCursorInput, agent);

  if (isNotNil(fileSuggestions)) return fileSuggestions;

  return resolveCommandSuggestion(preCursorInput, agent);
}

function matchQuery(pattern: RegExp, input: string): string | undefined {
  return pattern.exec(input)?.[1];
}

// A large ignore set makes the raw cache key enormous, so it is hashed to a
// fixed-size digest. The raw parts are still NUL-joined first so the digest
// is collision-free against the cwd/entry boundaries.
function cacheKey(cwd: string, ignored: Set<string>): string {
  return createHash('sha1')
    .update([cwd, ...[...ignored].sort()].join('\u0000'))
    .digest('hex');
}

async function getProjectFileCache(
  cwd: string,
  ignored: Set<string>
): Promise<Nullable<FileListCache>> {
  const key = cacheKey(cwd, ignored);

  if (hasFreshFileList(key)) return fileListCache;

  if (isNil(fileListLoad) || fileListLoad.key !== key) {
    fileListLoad = { key, files: loadProjectFiles(cwd, ignored, key) };
    void fileListLoad.files.catch(() => {
      if (fileListLoad?.key === key) fileListLoad = undefined;
    });
  }

  return fileListLoad.files;
}

function hasFreshFileList(key: string): boolean {
  return (
    isNotNil(fileListCache) &&
    fileListCache.key === key &&
    fileListCache.expiresAt > Date.now()
  );
}

async function loadProjectFiles(
  cwd: string,
  ignored: Set<string>,
  key: string
): Promise<Nullable<FileListCache>> {
  const files = await Array.fromAsync(
    fs.promises.glob('**/*', {
      exclude: Array.from(ignored),
      cwd,
    })
  );

  const cache: FileListCache = {
    key,
    files: files.map(value => ({ value })),
    expiresAt: Date.now() + FILE_LIST_TTL_MS,
  };
  fileListCache = cache;

  return cache;
}

async function resolveFileSuggestions(
  preCursorInput: string,
  agent: Agent
): Promise<Nullable<Suggestions>> {
  const filePath = matchQuery(FILE_SUGGESTION_PATTERN, preCursorInput);

  if (isNil(filePath)) return;

  const cache = await getProjectFileCache(
    agent.cwd,
    agent.getConfigValue(ConfigKey.IGNORED_FILES, new Set())
  ).catch(() => undefined);

  if (isNil(cache)) return;

  const cached = lastFileSuggestions;
  if (
    isNotNil(cached) &&
    cached.query === filePath &&
    cached.source === cache
  ) {
    return cached.result;
  }

  const result: Suggestions = {
    type: SuggestionType.FILE,
    values: filterSuggestions(cache.files, filePath),
  };
  lastFileSuggestions = { query: filePath, source: cache, result };

  return result;
}

function resolveCommandSuggestion(
  preCursorInput: string,
  agent: Agent
): Nullable<Suggestions> {
  const command = matchQuery(COMMAND_PATTERN, preCursorInput);

  if (isNil(command)) return;

  return {
    type: SuggestionType.COMMAND,
    values: filterSuggestions(getCommandSuggestions(agent), command),
  };
}

function filterSuggestions(
  suggestions: Suggestion[],
  query: string
): Suggestion[] {
  const normalizedQuery = query.toLowerCase();

  if (isEmptyString(normalizedQuery, true)) {
    return suggestions.slice(0, MAX_SHOWN_SUGGESTIONS);
  }

  const matches: { suggestion: Suggestion; matchIndex: number }[] = [];

  for (const suggestion of suggestions) {
    const matchIndex = suggestion.value.toLowerCase().indexOf(normalizedQuery);

    if (matchIndex !== -1) matches.push({ suggestion, matchIndex });
  }

  return matches
    .sort((a, b) => {
      if (a.matchIndex !== b.matchIndex) return a.matchIndex - b.matchIndex;
      return a.suggestion.value.length - b.suggestion.value.length;
    })
    .map(({ suggestion }) => suggestion);
}
