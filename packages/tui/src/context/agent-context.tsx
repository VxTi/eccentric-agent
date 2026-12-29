import { type Message } from '@eccentric-agent/utils';
import {
  AgentEvents,
  ConfigKey,
  EventName,
  eventOn,
  type ReasoningEffort,
  type Agent,
  type SubmitMessageOptions,
  type AgentInstance,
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
  instance: AgentInstance;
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
  activeInstance,
}: {
  children: ReactNode;
  activeInstance: AgentInstance;
}): ReactNode {
  const { agent } = activeInstance;
  const dispatch = useAppDispatch();
  const store = useStore<RootState>();
  const messages = useAppSelector(state => state.agent.messages);

  const [reasoningEffort, setReasoningEffort] = useState<ReasoningEffort>(
    activeInstance.agent.reasoningEffort
  );
  const [autoApprove, setAutoApprove] = useState<boolean>(agent.autoApprove);
  const [queuedMessageCount, setQueuedMessageCount] = useState<number>(
    agent.messageQueue.remaining()
  );

  // Integrate the store's agent with the UI: subscribe to its events and the
  // process-global event bus, mirroring them into React / Redux. All
  // subscriptions share one AbortController so unmounting tears them down
  // together. The agent itself is owned by the store, so this provider never
  // creates or replaces it.
  useEffect(() => {
    const controller = new AbortController();

    agent.listen(
      AgentEvents.MESSAGE_QUEUE_SIZE_CHANGE,
      count => setQueuedMessageCount(count),
      controller.signal
    );
    agent.listen(
      AgentEvents.MESSAGE,
      message => dispatch(setMessage(message)),
      controller.signal
    );

    agent.onConfigChange(
      ConfigKey.AUTO_APPROVE,
      setAutoApprove,
      controller.signal
    );
    agent.onConfigChange(
      ConfigKey.REASONING_EFFORT,
      setReasoningEffort,
      controller.signal
    );

    eventOn(
      EventName.AGENT_MESSAGE,
      ({ detail }) => {
        // Only this TUI's session drives the message list.
        if (detail.sessionId !== agent.session.id) return;
        dispatch(setMessage(detail.message));
      },
      controller.signal
    );

    const onTurnInterrupted = (): void => {
      const updatedMessages = store
        .getState()
        .agent.messages.map(m =>
          'loading' in m ? { ...m, loading: false } : m
        );
      dispatch(setMessages(updatedMessages));
    };

    agent.listen(
      AgentEvents.TURN_INTERRUPTED,
      onTurnInterrupted,
      controller.signal
    );
    agent.listen(
      AgentEvents.USER_MESSAGE_SUBMITTED,
      message => dispatch(pushMessageHistoryItem(message)),
      controller.signal
    );

    return () => controller.abort();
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
      instance: activeInstance,
      submitMessage,
      messages,
      autoApprove,
      queuedMessageCount,
      toggleAutoApprove,
    }),
    [
      reasoningEffort,
      submitMessage,
      agent,
      activeInstance,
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
