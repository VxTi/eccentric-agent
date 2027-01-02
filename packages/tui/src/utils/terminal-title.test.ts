import { describe, expect, it, vi } from 'vitest';
import {
  TERMINAL_TITLE_OSC_PREFIX,
  TERMINAL_TITLE_OSC_SUFFIX,
} from '../constants';
import { setTerminalTitle } from './terminal-title';

const makeStream = ({ isTTY }: { isTTY: boolean }) => {
  const write = vi.fn();
  return { write, stream: { isTTY, write } as unknown as NodeJS.WriteStream };
};

const oscSequence = (title: string): string =>
  `${TERMINAL_TITLE_OSC_PREFIX}${title}${TERMINAL_TITLE_OSC_SUFFIX}`;

describe('setTerminalTitle', () => {
  it.each`
    title                                  | sanitized
    ${'Fix the flaky login test'}          | ${'Fix the flaky login test'}
    ${'title\u001b]0;injected\u0007still'} | ${'title]0;injectedstill'}
    ${'a\u0000b\u001fc\u007fd\u009fe'}     | ${'abcde'}
  `(
    'writes the exact OSC 0 sequence for "$sanitized", stripping control characters',
    ({ title, sanitized }) => {
      const { stream, write } = makeStream({ isTTY: true });

      setTerminalTitle(title, stream);

      expect(write).toHaveBeenCalledTimes(1);
      expect(write).toHaveBeenCalledWith(oscSequence(sanitized));
    }
  );

  it.each`
    title
    ${'\u0000\u001b\u0007\u007f\u009f'}
    ${''}
  `('writes nothing when "$title" is empty after sanitization', ({ title }) => {
    const { stream, write } = makeStream({ isTTY: true });

    setTerminalTitle(title, stream);

    expect(write).not.toHaveBeenCalled();
  });

  it.each`
    title
    ${'Fix the flaky login test'}
    ${'title\u001b]0;injected\u0007still'}
  `('writes nothing for "$title" when the stream is not a TTY', ({ title }) => {
    const { stream, write } = makeStream({ isTTY: false });

    setTerminalTitle(title, stream);

    expect(write).not.toHaveBeenCalled();
  });
});
