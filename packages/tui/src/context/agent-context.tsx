import { type Message } from '@eccentric-agent/utils';
import {
  AgentEvents,
  ConfigKey,
  EventName,
  eventOn,
  type ReasoningEffort,
  type Agent,
  type SubmitMessageOptions,
  Features,
} from '@eccentric-agent/core';
import {
  createContext,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { useStore } from 'react-redux';
import {
  useAppDispatch,
  useAppSelector,
  setMessage,
  setMessages,
  pushMessageHistoryItem,
  type RootState,
} from '../state';
import { isNonEmptyString } from '@vxti/typed';

export interface AgentContextInstance {
  agent: Agent;
  submitMessage: (input: string, options?: SubmitMessageOptions) => void;
  messages: Message[];
  reasoningEffort: ReasoningEffort;
  autoApprove: boolean;
  queuedMessageCount: number;
  toggleAutoApprove: () => void;
}

export const AgentContext = createContext<AgentContextInstance | undefined>(
  undefined
);

export function AgentProvider({
  children,
  agent,
}: {
  children: ReactNode;
  agent: Agent;
}): ReactNode {
  const dispatch = useAppDispatch();
  const store = useStore<RootState>();
  const messages = useAppSelector(state => state.agent.messages);

  const [reasoningEffort, setReasoningEffort] = useState<ReasoningEffort>(
    agent.reasoningEffort
  );
  const [autoApprove, setAutoApprove] = useState<boolean>(agent.autoApprove);
  const [queuedMessageCount, setQueuedMessageCount] = useState<number>(
    agent.messageQueue.remaining()
  );

  // Integrate the store's agent with the UI: mirror its events into React /
  // Redux and kick off skill and MCP discovery. The agent itself is owned by
  // the store, so this provider never creates or replaces it.
  useEffect(() => {
    void agent.loadSkills();
    void agent.loadMemories();

    if (Features.MCP) void agent.loadMcpServers();
    if (Features.LSP) void agent.startLspServers();

    const onMessage = (message: Message): void => {
      dispatch(setMessage(message));
    };

    const onQueueChange = (count: number): void => {
      setQueuedMessageCount(count);
    };

    agent.on(AgentEvents.MESSAGE_QUEUE_SIZE_CHANGE, onQueueChange);
    agent.on(AgentEvents.MESSAGE, onMessage);

    const offAutoApprove = agent.onConfigChange(
      ConfigKey.AUTO_APPROVE,
      setAutoApprove
    );
    const offReasoningEffort = agent.onConfigChange(
      ConfigKey.REASONING_EFFORT,
      setReasoningEffort
    );

    const offAgentMessage = eventOn(EventName.AGENT_MESSAGE, ({ detail }) => {
      // Only this TUI's session drives the message list.
      if (detail.sessionId !== agent.sessionId) return;
      dispatch(setMessage(detail.message));
    });

    const onTurnInterrupted = (): void => {
      const updatedMessages = store
        .getState()
        .agent.messages.map(m =>
          'loading' in m ? { ...m, loading: false } : m
        );
      dispatch(setMessages(updatedMessages));
    };

    const onUserMessageSubmitted = (message: string): void => {
      dispatch(pushMessageHistoryItem(message));
    };

    agent.on(AgentEvents.TURN_INTERRUPTED, onTurnInterrupted);
    agent.on(AgentEvents.USER_MESSAGE_SUBMITTED, onUserMessageSubmitted);

    return () => {
      agent.off(AgentEvents.MESSAGE, onMessage);
      agent.off(AgentEvents.MESSAGE_QUEUE_SIZE_CHANGE, onQueueChange);
      agent.off(AgentEvents.TURN_INTERRUPTED, onTurnInterrupted);
      agent.off(AgentEvents.USER_MESSAGE_SUBMITTED, onUserMessageSubmitted);
      offAgentMessage();
      offAutoApprove();
      offReasoningEffort();
    };
  }, [agent, dispatch, store]);

  const submitMessage = useCallback(
    (input: string, options?: SubmitMessageOptions) => {
      if (!isNonEmptyString(input, true)) return;

      void agent.submitMessage(input, options);
    },
    [agent]
  );

  const toggleAutoApprove = useCallback(() => {
    agent.toggleAutoApprove();
  }, [agent]);

  const value = useMemo<AgentContextInstance>(
    () => ({
      reasoningEffort,
      agent,
      submitMessage,
      messages,
      autoApprove,
      queuedMessageCount,
      toggleAutoApprove,
    }),
    [
      reasoningEffort,
      agent,
      submitMessage,
      messages,
      autoApprove,
      queuedMessageCount,
      toggleAutoApprove,
    ]
  );

  return (
    <AgentContext.Provider value={value}>{children}</AgentContext.Provider>
  );
}
