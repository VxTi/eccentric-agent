import { it } from 'vitest';
import type { Platform } from '../platform';
import type { Fn } from '../types';

export const testPlatform = (
  testName: string,
  platform: Platform,
  callback: Fn
) => {
  it(testName, () => {
    const currentPlatform = process.platform;
    Object.defineProperty(process, 'platform', {
      configurable: true,
      enumerable: true,
      value: platform,
    });

    callback();

    Object.defineProperty(process, 'platform', {
      configurable: true,
      enumerable: true,
      value: currentPlatform,
    });
  });
};
