export function numberedFile(length: number): string {
  return `${Array.from({ length }, (_, i) => `line ${i + 1}`).join('\n')}\n`;
}

export function numbered(from: number, to: number): string {
  const lines: string[] = [];
  for (let n = from; n <= to; n++) lines.push(`${n}\tline ${n}`);
  return lines.join('\n');
}

/** Parses `read_file` output (`<n>\t<line>` rows) back into 1-based pairs. */
export function parseNumberedLines(content: string): Array<[number, string]> {
  return content.split('\n').map(row => {
    const match = row.match(/^ *(\d+)\t(.*)$/);
    if (!match) throw new Error(`Malformed row: ${row}`);
    return [Number(match[1]), match[2]] as [number, string];
  });
}
