import './store';
import { describe, expect, it } from 'vitest';
import { stateWith } from '../../__testutils__/state-fixtures';
import { chatHistorySlice } from './chat-history-slice';

describe('Chat History Slice', () => {
  it('pushes entries in submission order', () => {
    const state = stateWith(
      ['first'],
      chatHistorySlice.actions.pushEntry('second')
    );

    expect(state.entries).toEqual(['first', 'second']);
  });

  it('clears history', () => {
    const state = stateWith(
      ['first', 'second'],
      chatHistorySlice.actions.clearHistory()
    );

    expect(state.entries).toEqual([]);
  });
});
