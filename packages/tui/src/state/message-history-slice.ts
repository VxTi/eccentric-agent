import type { Message } from '@eccentric-agent/common';
import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import { collapseCompletedToolCalls } from '@eccentric-agent/common';

export interface MessageHistoryState {
  messages: Message[];
  messageHistory: string[];
}

const initialState: MessageHistoryState = {
  messages: [],
  messageHistory: [],
};

export const messageHistorySlice = createSlice({
  name: 'agent',
  initialState,
  reducers: {
    pushMessageHistoryItem: (state, action: PayloadAction<string>) => {
      state.messageHistory.push(action.payload);
    },
    clearMessageHistory: state => {
      state.messageHistory = [];
    },
    setMessages: (state, action: PayloadAction<Message[]>) => {
      state.messages = action.payload;
    },
    addMessage: (state, action: PayloadAction<Message>) => {
      state.messages.push(action.payload);
    },
    setMessage: (state, action: PayloadAction<Message>) => {
      const i = state.messages.findIndex(m => m.id === action.payload.id);
      if (i < 0) {
        state.messages.push(action.payload);
        collapseCompletedToolCalls(state.messages, state.messages.length - 1);
      } else {
        state.messages[i] = action.payload;
        collapseCompletedToolCalls(state.messages, i);
      }
    },
    clearMessages: state => {
      state.messages = [];
    },
  },
});

export const {
  setMessages,
  addMessage,
  setMessage,
  clearMessages,
  pushMessageHistoryItem,
  clearMessageHistory,
} = messageHistorySlice.actions;

export const agent = {
  ...messageHistorySlice.actions,
  reducer: messageHistorySlice.reducer,
  slice: messageHistorySlice,
};
