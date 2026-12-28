import os from 'node:os';
import path from 'node:path';
import type { FilePath } from './fs';

export enum Platform {
  DARWIN = 'darwin',
  WINDOWS = 'win32',
  LINUX = 'linux',
}

export function getPlatform(): Platform {
  switch (process.platform) {
    case 'darwin':
      return Platform.DARWIN;
    case 'win32':
      return Platform.WINDOWS;
    default:
      return Platform.LINUX;
  }
}

export function getApplicationDataRoot(): FilePath {
  const platform = getPlatform();
  switch (platform) {
    case Platform.DARWIN:
      return path.join(os.homedir(), 'Library', 'Application Support');
    case Platform.WINDOWS:
      return (
        process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming')
      );
    case Platform.LINUX:
      return (
        process.env.XDG_DATA_HOME ?? path.join(os.homedir(), '.local', 'share')
      );
  }
}
