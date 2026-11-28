import {
  createContext,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from 'react';
import type { Agent } from '../../lib/agent/agent';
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
  submitMessage: (input: string) => void;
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
    agent.setReasoningEffort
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

    if (Features.MCP) void agent.loadMcpServers();

    const onMessage = (message: Message): void => {
      dispatch(setMessage(message));
    };

    const onReasoningEffortChange = (effort: ReasoningEffort): void => {
      setReasoningEffort(effort);
    };

    const onQueueChange = (count: number): void => {
      setQueuedMessageCount(count);
    };

    const offAutoApproveChange = agent.onConfigChange(
      ConfigKey.AUTO_APPROVE,
      setAutoApprove
    );

    agent.on(AgentEvents.REASONING_EFFORT_CHANGE, onReasoningEffortChange);
    agent.on(AgentEvents.MESSAGE_QUEUE_SIZE_CHANGE, onQueueChange);
    agent.on(AgentEvents.MESSAGE_DELTA, onMessage);

    const offAgentMessage = eventOn(EventName.AGENT_MESSAGE, ({ detail }) =>
      dispatch(setMessage(detail))
    );

    return () => {
      agent.off(AgentEvents.MESSAGE_DELTA, onMessage);
      agent.off(AgentEvents.REASONING_EFFORT_CHANGE, onReasoningEffortChange);
      agent.off(AgentEvents.MESSAGE_QUEUE_SIZE_CHANGE, onQueueChange);
      offAutoApproveChange();
      offAgentMessage();
    };
  }, [agent, dispatch]);

  const submitMessage = useCallback(
    (input: string) => {
      if (!isNonEmptyString(input, true)) return;

      void agent.submitMessage(input);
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
