import type { FilePath } from '@eccentric-agent/utils';
import { isNil } from '@vxti/typed';
import type { SessionId } from './session';
import { appendFileSync } from 'node:fs';
import {
  getApplicationLogFilePath,
  getSessionLogFilePath,
} from './app-directory';

type LogData = Record<PropertyKey, unknown>;

export interface ILogger {
  log(message: string, fields?: LogData): void;

  debug(message: string, fields?: LogData): void;
}

abstract class AbstractLogger implements ILogger {
  // The path is resolved on every write so a directory deleted (or reset,
  // in tests) after construction is re-created instead of failing forever.
  protected constructor(private readonly resolveLogPath: () => FilePath) {}

  public log(message: string, fields?: LogData) {
    this.write(message, fields);
  }

  public debug(message: string, fields?: LogData) {
    if (process.env.NODE_ENV !== 'debug') return;
    this.write(message, fields);
  }

  private write(message: string, fields?: LogData) {
    try {
      const line = `${this.formatLine(message, fields)}\n`;
      try {
        appendFileSync(this.resolveLogPath(), line);
      } catch {
        process.stderr.write(line);
      }
    } catch {
      // A logging failure must never take down the protocol loop.
    }
  }

  private formatLine(message: string, fields?: LogData): string {
    let line = `${new Date().toISOString()} ${message}`;
    if (isNil(fields)) return line;

    for (const [key, value] of Object.entries(fields)) {
      if (value === undefined) continue;
      line += ` ${key}=${this.formatValue(value)}`;
    }
    return line;
  }

  private formatValue(value: unknown): string {
    if (typeof value === 'string') return value;
    // Errors stringify to `{}`; the message is the only useful part on one line.
    if (value instanceof Error) return value.message;
    return JSON.stringify(value);
  }
}

export class SessionLogger extends AbstractLogger implements ILogger {
  public constructor(sessionId: SessionId) {
    super(() => getSessionLogFilePath(sessionId));
  }
}

export class GlobalLogger extends AbstractLogger implements ILogger {
  private static instance = new GlobalLogger();

  public constructor() {
    super(getApplicationLogFilePath);
  }

  public static log = GlobalLogger.instance.log.bind(GlobalLogger.instance);

  public static debug = GlobalLogger.instance.debug.bind(GlobalLogger.instance);
}
