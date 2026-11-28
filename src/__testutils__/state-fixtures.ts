import { chatHistorySlice } from '../lib/state/chat-history-slice';

type ChatHistoryState = ReturnType<typeof chatHistorySlice.reducer>;

export function stateWith(
  entries: string[],
  action: Parameters<typeof chatHistorySlice.reducer>[1]
): ChatHistoryState {
  return chatHistorySlice.reducer(
    entries.reduce(
      (state, entry) =>
        chatHistorySlice.reducer(
          state,
          chatHistorySlice.actions.pushEntry(entry)
        ),
      chatHistorySlice.getInitialState()
    ),
    action
  );
}
