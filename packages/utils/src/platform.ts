import os from 'node:os';
import path from 'node:path';
import type { FilePath } from './fs';

export enum Platform {
  DARWIN = 'darwin',
  WINDOWS = 'win32',
  LINUX = 'linux',
  UNKNOWN = 'unknown',
}

export function getPlatform(): Platform {
  switch (process.platform) {
    case 'darwin':
      return Platform.DARWIN;
    case 'win32':
      return Platform.WINDOWS;
    case 'linux':
      return Platform.LINUX;
    default:
      return Platform.UNKNOWN;
  }
}

export function getApplicationDataRoot(): FilePath {
  const platform = getPlatform();
  const home = os.homedir();
  switch (platform) {
    case Platform.DARWIN:
      return path.posix.join(home, 'Library', 'Application Support');
    case Platform.WINDOWS:
      return path.win32.resolve(
        process.env.APPDATA ?? path.win32.join(home, 'AppData', 'Roaming')
      );
    case Platform.LINUX:
      return path.posix.resolve(
        process.env.XDG_DATA_HOME ?? path.posix.join(home, '.local', 'share')
      );
    case Platform.UNKNOWN:
      throw new Error('Unsupported platform');
  }
}
