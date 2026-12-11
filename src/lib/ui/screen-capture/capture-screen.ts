import { Result } from '@/utils';
import { type Optional, wrapOptional } from '../../optional';
import { DarwinScreenCapturer } from './darwin-screen-capturer';
import { LinuxScreenCapturer } from './linux-screen-capturer';
import type {
  CaptureResult,
  CaptureTarget,
  ScreenCapturer,
} from './screen-capturer';
import { WindowsScreenCapturer } from './windows-screen-capturer';

export async function captureScreen(
  target: CaptureTarget
): Promise<Result<CaptureResult, string>> {
  const capturer = createScreenCapturer(process.platform);
  if (!capturer.hasValue()) {
    return Result.Error(unsupportedPlatformMessage(process.platform));
  }

  return capturer.value().capture(target);
}

function createScreenCapturer(
  platform: NodeJS.Platform
): Optional<ScreenCapturer> {
  return wrapOptional(() => {
    switch (platform) {
      case 'darwin':
        return new DarwinScreenCapturer();
      case 'win32':
        return new WindowsScreenCapturer();
      case 'linux':
        return new LinuxScreenCapturer();
      default:
        return undefined;
    }
  });
}

function unsupportedPlatformMessage(platform: NodeJS.Platform): string {
  return `Screen capture is not supported on this platform (${platform}).`;
}
