import { isNonEmptyString } from '@vxti/typed';

export const enum Position {
  START = 'start',
  MIDDLE = 'middle',
  END = 'end',
}
export function ellipsize(
  input: string,
  length: number,
  at: Position = Position.END
): string {
  if (input.length <= length) return input;

  if (length <= 3) return '...';

  switch (at) {
    case Position.START:
      return `...${input.slice(input.length - length + 3, input.length)}`;
    case Position.MIDDLE:
      return `${input.slice(0, length / 2)}...${input.slice(input.length - length / 2 + 3, input.length)}`;
    case Position.END:
      return `${input.slice(0, length - 3)}...`;
  }
}

export const LINE_BREAK = /\r?\n/;

export function detectLineEnding(content: string): string {
  return content.match(LINE_BREAK)?.[0] ?? '\n';
}

export function toUnixLineEndings(text: string): string {
  return text.replace(/\r\n/g, '\n');
}

export function capitalize(input: string): string {
  return input.charAt(0).toUpperCase() + input.slice(1);
}

/** Minimum number of single-character insertions, deletions or substitutions turning `a` into `b`. */
export function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length < b.length) return levenshteinDistance(b, a);

  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const substitution = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(
        (previous[j] ?? 0) + 1,
        (current[j - 1] ?? 0) + 1,
        (previous[j - 1] ?? 0) + substitution
      );
    }
    previous = current;
  }
  return previous[b.length] ?? 0;
}

export function stripAnsi(input: string): string {
  return input.replace(/\u001b\[[0-9;]*m/g, '');
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1 << 30) return `${(bytes / (1 << 30)).toFixed(1)}GB`;

  if (bytes >= 1 << 20) return `${(bytes / (1 << 20)).toFixed(1)}MB`;
  if (bytes >= 1 << 10) return `${(bytes / (1 << 10)).toFixed(1)}KB`;

  return `${bytes} bytes`;
}

export function formatTokenCount(amount: number): string {
  if (amount < 1000) {
    return `${amount}`;
  }

  return `${(amount / 1000).toFixed(amount < 10_000 && amount % 1000 !== 0 ? 1 : 0)}K`;
}

export function formatPercentageSymbol(percentage: number): string {
  if (percentage < 25) return '○';
  if (percentage < 50) return '◔';
  if (percentage < 75) return '◑';

  // slight margin to ensure we know we're almost there
  if (percentage < 99) return '◕';

  return '●';
}

export function filterByLabelMatch<T>(
  items: T[],
  getLabel: (item: T) => string,
  query: string
): T[] {
  if (!isNonEmptyString(query)) return items;
  return items.filter(item => matchesQuery(getLabel(item), query));
}

// Every whitespace-separated query token must match: as a substring of the
// whole label, as an in-order subsequence of it (initials, dropped letters),
// or fuzzily as a near word of it — Levenshtein distance within a tolerance
// proportional to the token's length.
function matchesQuery(label: string, query: string): boolean {
  const normalizedLabel = label.toLowerCase();
  const labelWords = normalizedLabel.split(/\s+/);
  return query
    .toLowerCase()
    .split(/\s+/)
    .every(token => matchesToken(token, normalizedLabel, labelWords));
}

function matchesToken(
  token: string,
  label: string,
  labelWords: string[]
): boolean {
  if (label.includes(token)) return true;
  if (isSubsequence(token, label)) return true;
  const maxDistance = Math.max(1, Math.floor(token.length / 4));
  return labelWords.some(
    word => levenshteinDistance(token, word) <= maxDistance
  );
}

function isSubsequence(token: string, label: string): boolean {
  let cursor = 0;
  for (const char of token) {
    cursor = label.indexOf(char, cursor);
    if (cursor === -1) return false;
    cursor++;
  }
  return true;
}
