import type { SessionId } from './session/common';
import { appendFileSync } from 'node:fs';
import {
  getApplicationLogFilePath,
  getSessionLogFilePath,
} from './app-directory';

export interface ILogger {
  log(message: string, ...fields: ReadonlyArray<unknown>): void;

  debug(message: string, ...fields: ReadonlyArray<unknown>): void;
}

export class Logger implements ILogger {
  private constructor(private readonly pathResolver: () => string) {}

  public static global: ILogger = new Logger(getApplicationLogFilePath);

  public static fromSession(sessionId: SessionId): Logger {
    return new Logger(() => getSessionLogFilePath(sessionId));
  }

  public log(message: string, ...fields: ReadonlyArray<unknown>) {
    write(this.pathResolver, message, fields);
  }

  public debug(message: string, ...fields: ReadonlyArray<unknown>) {
    if (process.env.NODE_ENV !== 'debug') return;
    write(this.pathResolver, message, fields);
  }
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
