import { describe, expect, it } from 'vitest';
import { createGlider } from './scroll-glider';

describe('createGlider', () => {
  it('starts at zero and advance is a no-op before any glide', () => {
    const glider = createGlider({ approachFraction: 0.5, snapDistance: 1 });

    glider.advance();

    expect(glider.current).toBe(0);
    expect(glider.target).toBe(0);
    expect(glider.hasArrived()).toBe(true);
  });

  it.each`
    target | direction
    ${100} | ${'downward'}
    ${-50} | ${'upward'}
  `('glideTo $direction sets only the target', ({ target }) => {
    const glider = createGlider({ approachFraction: 0.5, snapDistance: 1 });

    glider.glideTo(target);

    expect(glider.target).toBe(target);
    expect(glider.current).toBe(0);
    expect(glider.hasArrived()).toBe(false);
  });

  it.each`
    fraction | start  | target | afterFirstAdvance
    ${0.5}   | ${0}   | ${100} | ${50}
    ${0.5}   | ${0}   | ${3}   | ${1.5}
    ${0.4}   | ${0}   | ${10}  | ${4}
    ${0.5}   | ${100} | ${40}  | ${70}
    ${0.5}   | ${-20} | ${-40} | ${-30}
  `(
    'first advance moves current by $fraction of the remaining distance',
    ({ fraction, start, target, afterFirstAdvance }) => {
      const glider = createGlider({
        approachFraction: fraction,
        snapDistance: 1,
      });
      glider.snapTo(start);
      glider.glideTo(target);

      glider.advance();

      expect(glider.current).toBe(afterFirstAdvance);
      expect(glider.hasArrived()).toBe(false);
    }
  );

  it.each`
    target | afterFirst | afterSecond | afterThird | afterFourth | afterFifth
    ${10}  | ${5}       | ${7.5}      | ${8.75}    | ${9.375}    | ${10}
    ${-10} | ${-5}      | ${-7.5}     | ${-8.75}   | ${-9.375}   | ${-10}
  `(
    'repeated advances converge onto $target and snap exactly once within snapDistance',
    ({
      target,
      afterFirst,
      afterSecond,
      afterThird,
      afterFourth,
      afterFifth,
    }) => {
      const glider = createGlider({ approachFraction: 0.5, snapDistance: 1 });
      glider.glideTo(target);

      glider.advance();
      expect(glider.current).toBe(afterFirst);

      glider.advance();
      expect(glider.current).toBe(afterSecond);

      glider.advance();
      expect(glider.current).toBe(afterThird);

      glider.advance();
      expect(glider.current).toBe(afterFourth);

      glider.advance();
      expect(glider.current).toBe(afterFifth);
      expect(glider.hasArrived()).toBe(true);
    }
  );

  it('advance is idempotent once arrived', () => {
    const glider = createGlider({ approachFraction: 0.5, snapDistance: 1 });
    glider.glideTo(4);

    glider.advance();
    glider.advance();
    glider.advance();

    expect(glider.current).toBe(4);
    expect(glider.hasArrived()).toBe(true);

    glider.advance();
    glider.advance();

    expect(glider.current).toBe(4);
  });

  it.each`
    snapped
    ${42}
    ${-7}
  `(
    'snapTo $snapped moves immediately and advance keeps it there',
    ({ snapped }) => {
      const glider = createGlider({ approachFraction: 0.5, snapDistance: 1 });

      glider.snapTo(snapped);

      expect(glider.current).toBe(snapped);
      expect(glider.target).toBe(snapped);
      expect(glider.hasArrived()).toBe(true);

      glider.advance();

      expect(glider.current).toBe(snapped);
    }
  );
});
