import { describe, expect, it, vi } from 'vitest';

/**
 * The module imports `ScrollList`, whose hook barrel reaches the agent graph
 * where a circular import crashes class evaluation from a unit test; these
 * tests only exercise the pure predicate, so stub the rendering hooks.
 */
vi.mock('../../hooks', () => ({
  useWheelScroll: () => undefined,
}));

import { isScrollToBottomButtonVisible } from './message-list';

describe('isScrollToBottomButtonVisible', () => {
  it.each`
    contentHeight | maxScroll | viewportHeight | scrollTop | visible
    ${14}         | ${4}      | ${10}          | ${4}      | ${false}
    ${20}         | ${10}     | ${10}          | ${0}      | ${true}
    ${20}         | ${10}     | ${10}          | ${4}      | ${true}
    ${20}         | ${10}     | ${10}          | ${5}      | ${true}
    ${20}         | ${10}     | ${10}          | ${6}      | ${false}
    ${20}         | ${10}     | ${10}          | ${9}      | ${false}
    ${20}         | ${10}     | ${10}          | ${10}     | ${false}
    ${20}         | ${20}     | ${0}           | ${0}      | ${false}
    ${0}          | ${0}      | ${10}          | ${0}      | ${false}
  `(
    'is $visible for content $contentHeight, maxScroll $maxScroll, viewport $viewportHeight, scrollTop $scrollTop',
    ({ contentHeight, maxScroll, viewportHeight, scrollTop, visible }) => {
      expect(
        isScrollToBottomButtonVisible({
          contentHeight,
          maxScroll,
          viewportHeight,
          scrollTop,
        })
      ).toBe(visible);
    }
  );
});
