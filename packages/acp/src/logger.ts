/**
 * One-line diagnostics on stderr. stdout carries the ACP JSON-RPC protocol, so
 * nothing may ever write there; stderr is the only safe channel.
 */
export function log(message: string, ...fields: ReadonlyArray<unknown>): void {
  try {
    process.stderr.write(`${formatLine(message, fields)}\n`);
  } catch {
    // A logging failure must never take down the protocol loop.
  }
}

function formatLine(message: string, fields: ReadonlyArray<unknown>): string {
  let line = `${new Date().toISOString()} ${message}`;
  for (let index = 0; index < fields.length; index += 2) {
    const value = fields[index + 1];
    if (value === undefined) continue;
    line += ` ${String(fields[index])}=${format(value)}`;
  }
  return line;
}

function format(value: unknown): string {
  if (typeof value === 'string') return value;
  // Errors stringify to `{}`; the message is the only useful part on one line.
  if (value instanceof Error) return value.message;
  return JSON.stringify(value);
}
