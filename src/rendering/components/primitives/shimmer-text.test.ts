import { describe, expect, it } from 'vitest';
import { characterBrightness } from './shimmer-text';

const BRIGHTNESS = { min: 80, max: 200 };

describe('characterBrightness', () => {
  it('stays within the configured brightness range', () => {
    for (let charIndex = 0; charIndex < 8; charIndex++) {
      const level = characterBrightness(charIndex, 0, 8, BRIGHTNESS);

      expect(level).toBeGreaterThanOrEqual(BRIGHTNESS.min);
      expect(level).toBeLessThanOrEqual(BRIGHTNESS.max);
    }
  });

  it('peaks a quarter wavelength ahead of the offset', () => {
    expect(characterBrightness(1, 0, 4, BRIGHTNESS)).toBe(BRIGHTNESS.max);
  });

  it('troughs three quarters of a wavelength ahead of the offset', () => {
    expect(characterBrightness(3, 0, 4, BRIGHTNESS)).toBe(BRIGHTNESS.min);
  });

  it('wraps the wave around the end of the text', () => {
    expect(characterBrightness(0, 3, 4, BRIGHTNESS)).toBe(BRIGHTNESS.max);
  });
});
