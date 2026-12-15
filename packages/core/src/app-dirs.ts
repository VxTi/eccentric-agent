import type { FilePath } from '@eccentric-agent/utils';
import { mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const APPLICATION_DIRECTORY_NAME = 'Eccentric Agent';
export const APPLICATION_LOG_FILE_NAME = 'eccentric-agent.log';
export const SESSION_DIRECTORY_NAME = 'sessions';
export const SESSION_LOG_FILE_NAME = 'session.log';

let applicationDirectory: string | undefined;

/** The per-user application directory, created on first use. */
export function getApplicationDirectory(): FilePath {
  if (applicationDirectory === undefined) {
    const directory = path.join(
      applicationDataRoot(),
      APPLICATION_DIRECTORY_NAME
    );
    mkdirSync(directory, { recursive: true });
    applicationDirectory = directory;
  }
  return applicationDirectory;
}

export function getApplicationLogFilePath(): FilePath {
  return path.join(getApplicationDirectory(), APPLICATION_LOG_FILE_NAME);
}

/** The per-session log file inside `sessions/<sessionId>`, creating the
 *  session directory on first use. */
export function getSessionLogFilePath(sessionId: string): FilePath {
  const directory = path.join(
    getApplicationDirectory(),
    SESSION_DIRECTORY_NAME,
    sessionId
  );
  mkdirSync(directory, { recursive: true });
  return path.join(directory, SESSION_LOG_FILE_NAME);
}

export function resetApplicationDirectoryCache(): void {
  applicationDirectory = undefined;
}

function applicationDataRoot(): string {
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support');
  }
  if (process.platform === 'win32') {
    return process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming');
  }
  return (
    process.env.XDG_DATA_HOME ?? path.join(os.homedir(), '.local', 'share')
  );
}
