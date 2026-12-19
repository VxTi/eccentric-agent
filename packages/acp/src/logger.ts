import { appendFileSync } from 'node:fs';
import {
  getApplicationLogFilePath,
  getSessionLogFilePath,
} from '@eccentric-agent/core';

/**
 * One-line diagnostics into the application log file. stdout carries the ACP
 * JSON-RPC protocol, so nothing may ever write there; when a log file is
 * unavailable, stderr is the fallback channel.
 */
export function log(message: string, ...fields: ReadonlyArray<unknown>): void {
  write(getApplicationLogFilePath, message, fields);
}

/** Session-scoped diagnostics into `sessions/<sessionId>/session.log`. */
export function logSession(
  sessionId: string,
  message: string,
  ...fields: ReadonlyArray<unknown>
): void {
  write(() => getSessionLogFilePath(sessionId), message, fields);
}

function write(
  resolveFilePath: () => string,
  message: string,
  fields: ReadonlyArray<unknown>
): void {
  try {
    const line = `${formatLine(message, fields)}\n`;
    try {
      appendFileSync(resolveFilePath(), line);
    } catch {
      process.stderr.write(line);
    }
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
