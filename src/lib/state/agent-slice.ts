import type { ReasoningState } from '../events/events';
import type { Message } from '../types/messages';
import { createSlice, type PayloadAction } from '@reduxjs/toolkit';
import { Agent } from '../agent/agent';
import { collapseCompletedToolCalls } from '../utils/message-utils';
import { defaultController } from './app';

export interface AgentState {
  messages: Message[];
  reasoning: ReasoningState;
  agent: Agent;
}

export const workingDirectory =
  process.env.ECA_CWD ?? process.env.CWD ?? process.cwd();

const initialState: AgentState = {
  messages: [],
  reasoning: { active: false },
  agent: new Agent(defaultController.signal, workingDirectory),
};

export const agentSlice = createSlice({
  name: 'agent',
  initialState,
  reducers: {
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
    setReasoning: (state, action: PayloadAction<ReasoningState>) => {
      state.reasoning = action.payload;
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
  setReasoning,
  clearMessages,
} = agentSlice.actions;

export const agent = {
  ...agentSlice.actions,
  reducer: agentSlice.reducer,
  slice: agentSlice,
};
