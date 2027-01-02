import { isNonEmptyString } from '@vxti/typed';
import {
  TERMINAL_TITLE_OSC_PREFIX,
  TERMINAL_TITLE_OSC_SUFFIX,
} from '../constants';

// Control characters (C0, DEL, C1) are stripped so a model-generated summary
// cannot inject escape sequences into the terminal's title state.
const CONTROL_CHARACTERS = /[\u0000-\u001F\u007F-\u009F]/g;

export function setTerminalTitle(
  title: string,
  stream: NodeJS.WriteStream = process.stdout
): void {
  const sanitized = title.replace(CONTROL_CHARACTERS, '');
  if (!isNonEmptyString(sanitized, true) || !stream.isTTY) return;

  stream.write(
    TERMINAL_TITLE_OSC_PREFIX + sanitized + TERMINAL_TITLE_OSC_SUFFIX
  );
}
