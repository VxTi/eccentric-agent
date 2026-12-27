import type { FilePath } from '@eccentric-agent/utils';
import type { SessionId } from './session/session';
import { mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const APPLICATION_DIRECTORY_NAME = 'Eccentric Agent';
export const APPLICATION_LOG_FILE_NAME = 'eccentric-agent.log';
export const SESSION_DIRECTORY_NAME = 'sessions';
export const SESSION_LOG_FILE_NAME = 'session.log';

let applicationDirectory: string | undefined;

// Session ids are interpolated into paths below and may come from external
// clients (ACP session/cancel logs raw client ids), so anything outside this
// pattern is rejected rather than allowed to traverse out of the app dir.
const SESSION_ID_PATTERN = /^[\w.-]+$/;

const sessionLogFilePaths = new Map<string, FilePath>();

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
export function getSessionLogFilePath(sessionId: SessionId): FilePath {
  assertValidSessionId(sessionId);
  const cached = sessionLogFilePaths.get(sessionId);
  if (cached !== undefined) {
    return cached;
  }
  const directory = path.join(
    getApplicationDirectory(),
    SESSION_DIRECTORY_NAME,
    sessionId
  );
  mkdirSync(directory, { recursive: true });
  const filePath = path.join(directory, SESSION_LOG_FILE_NAME);
  sessionLogFilePaths.set(sessionId, filePath);
  return filePath;
}

export function resetApplicationDirectoryCache(): void {
  applicationDirectory = undefined;
  // Session directories derive from the app dir, so their cached paths are
  // stale once it re-resolves.
  sessionLogFilePaths.clear();
}

function assertValidSessionId(sessionId: SessionId): void {
  if (!SESSION_ID_PATTERN.test(sessionId)) {
    throw new Error(
      `Invalid session id "${sessionId}": session ids may only contain letters, digits, dots, underscores and dashes.`
    );
  }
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
