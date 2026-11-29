import {
  createContext,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from 'react';
import type { Agent, SubmitMessageOptions } from '../../lib/agent/agent';
import {
  AgentEvents,
  ConfigKey,
  type ReasoningEffort,
} from '../../lib/agent/agent-base';
import { EventName, eventOn } from '../../lib/events/events';
import { Features } from '../../lib/feaures';
import { useAppDispatch, useAppSelector, setMessage } from '../../lib/state';
import type { Message } from '../../lib/types/messages';
import { isNonEmptyString } from '@vxti/typed';
import { getGitInfo } from '../../lib/utils/git';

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
  const messages = useAppSelector(state => state.agent.messages);

  const [reasoningEffort, setReasoningEffort] = useState<ReasoningEffort>(
    agent.reasoningEffort
  );
  const [autoApprove, setAutoApprove] = useState<boolean>(agent.autoApprove);
  const [queuedMessageCount, setQueuedMessageCount] = useState<number>(
    agent.messageQueue.remaining()
  );

  useEffect(() => {
    getGitInfo(agent.cwd)
      .then(info => {
        agent.setGitIgnored(info.ignored);
      })
      .catch(() => {
        // No-op
      });
  }, [agent]);

  // Integrate the store's agent with the UI: mirror its events into React /
  // Redux and kick off skill and MCP discovery. The agent itself is owned by
  // the store, so this provider never creates or replaces it.
  useEffect(() => {
    void agent.loadSkills();
    void agent.loadMemories();

    if (Features.MCP) void agent.loadMcpServers();

    const onMessage = (message: Message): void => {
      dispatch(setMessage(message));
    };

    const onQueueChange = (count: number): void => {
      setQueuedMessageCount(count);
    };

    agent.on(AgentEvents.MESSAGE_QUEUE_SIZE_CHANGE, onQueueChange);
    agent.on(AgentEvents.MESSAGE_DELTA, onMessage);

    const offAutoApprove = agent.onConfigChange(
      ConfigKey.AUTO_APPROVE,
      setAutoApprove
    );
    const offReasoningEffort = agent.onConfigChange(
      ConfigKey.REASONING_EFFORT,
      setReasoningEffort
    );

    const offAgentMessage = eventOn(EventName.AGENT_MESSAGE, ({ detail }) =>
      dispatch(setMessage(detail))
    );

    return () => {
      agent.off(AgentEvents.MESSAGE_DELTA, onMessage);
      agent.off(AgentEvents.MESSAGE_QUEUE_SIZE_CHANGE, onQueueChange);
      offAgentMessage();
      offAutoApprove();
      offReasoningEffort();
    };
  }, [agent, dispatch]);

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
