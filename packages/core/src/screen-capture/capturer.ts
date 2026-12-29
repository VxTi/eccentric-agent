import type {
  CaptureResult,
  CaptureTarget,
  ScreenCapturer,
} from './screen-capturer';
import {
  getPlatform,
  type Optional,
  Platform,
  Result,
  wrapOptional,
} from '@eccentric-agent/utils';
import { DarwinScreenCapturer } from './darwin-screen-capturer';
import { LinuxScreenCapturer } from './linux-screen-capturer';
import { WindowsScreenCapturer } from './windows-screen-capturer';

export async function captureScreen(
  target: CaptureTarget
): Promise<Result<CaptureResult, string>> {
  const platform = getPlatform();
  const capturer = createScreenCapturer(platform);
  if (!capturer.hasValue()) {
    return Result.Error(unsupportedPlatformMessage(platform));
  }

  return capturer.value().capture(target);
}

function createScreenCapturer(platform: Platform): Optional<ScreenCapturer> {
  return wrapOptional(() => {
    switch (platform) {
      case Platform.DARWIN:
        return new DarwinScreenCapturer();
      case Platform.WINDOWS:
        return new WindowsScreenCapturer();
      case Platform.LINUX:
        return new LinuxScreenCapturer();
      default:
        return undefined;
    }
  });
}

function unsupportedPlatformMessage(platform: Platform): string {
  return `Screen capture is not supported on this platform (${platform}).`;
}
