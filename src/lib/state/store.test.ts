import { describe, expect, it } from 'vitest';
import { createAgent } from '@__testutils__/agent-fixtures';
import { store } from './store';
import {
  setMessages,
  addMessage,
  setMessage,
  clearMessages,
} from './message-history-slice';
import { setController, exit } from './app';
import { TaskStatus } from '../agent/tasks';
import { type Message, MessageType } from '../types/messages';

describe('Redux Store and Slices', () => {
  describe('Agent Slice', () => {
    it('should manage messages', () => {
      const msg1: Message = {
        id: '1',
        type: MessageType.USER,
        content: 'hello',
      };
      const msg2: Message = {
        id: '2',
        type: MessageType.ASSISTANT,
        content: 'hi',
      };

      store.dispatch(setMessages([msg1]));
      expect(store.getState().agent.messages).toHaveLength(1);
      expect(store.getState().agent.messages[0]?.content).toBe('hello');

      store.dispatch(addMessage(msg2));
      expect(store.getState().agent.messages).toHaveLength(2);

      const msg1Updated: Message = {
        type: MessageType.USER,
        id: '1',
        content: 'hello world',
      };
      store.dispatch(setMessage(msg1Updated));
      expect(store.getState().agent.messages[0]?.content).toBe('hello world');

      store.dispatch(clearMessages());
      expect(store.getState().agent.messages).toHaveLength(0);
    });

    it('manages tasks through the agent instance', () => {
      const { taskList } = createAgent('/test');
      taskList.set([
        {
          id: 'task-1',
          description: 'Do something',
          status: TaskStatus.PENDING,
        },
      ]);
      expect(taskList.tasks).toHaveLength(1);
      expect(taskList.tasks[0]?.status).toBe(TaskStatus.PENDING);

      taskList.updateTasks([{ id: 'task-1', status: TaskStatus.COMPLETED }]);
      expect(taskList.tasks[0]?.status).toBe(TaskStatus.COMPLETED);
    });
  });

  describe('App Slice', () => {
    it('should manage controller and exit', () => {
      const controller = new AbortController();
      store.dispatch(setController(controller));
      expect(store.getState().app.controller.signal.aborted).toBe(false);

      store.dispatch(exit());
      expect(store.getState().app.controller.signal.aborted).toBe(true);
    });
  });
});
