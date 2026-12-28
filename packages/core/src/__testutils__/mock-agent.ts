import { EventEmitter } from 'node:events';
import {
  BitSet,
  type DeferredTaskStatus,
  type FilePath,
  type Message,
  MessageType,
} from '@eccentric-agent/utils';
import {
  AgentEvents,
  ConfigKey,
  ReasoningEffort,
  StatusFlag,
} from '../agent-base';
import {
  emitEvent,
  EventName,
  type SelectedInputOption,
  SubagentState,
  SubagentStopReason,
  type UserInputRequest,
} from '../events';
import { requestUserInput } from '../events';
import {
  createSessionEventEmitter,
  type SessionEventEmitter,
} from '../session/session-event-emitter';
import { createSessionId, type SessionId } from '../session/common';
import type { AgentSkill, StatefulAgentSkill } from '../skills/model';
import { type Session } from '../session/session';
import type { StreamMessageDelta } from '../stream-blocks';
import type { ToolSelectionOption } from '../tools';
// Deep import: this fixture is itself part of vi.mock module graphs, so it
// must not pull the whole __testutils__ barrel in.
import { mockSession } from './session-fixtures';

/** One CONTEXT_USAGE event the mock emits while a turn runs. */
export interface EmittedUsage {
  input: number;
  output: number;
  /** Emitted under another session's id, as a sub-agent would. */
  asSessionId?: SessionId;
}

export interface DeferredTaskSpec {
  goal: string;
  status: DeferredTaskStatus;
  report?: string;
}

/** The scripted traffic of one delegated task, emitted when the turn runs. */
export interface MockSubagent {
  /** Defaults to a fresh id, like core's SubAgent. */
  sessionId?: SessionId;
  /** The delegating tool execution; all children of a batch share it. */
  toolCallId?: string;
  title: string;
  goal: string;
  /** Terminal state; defaults to a successful `end_turn`. */
  settle?: 'end_turn' | 'error';
  /** Reasoning deltas, accumulated under stable block ids. */
  reasoning?: Array<{ id: string; content: string }>;
  /** Cumulative assistant text under one id, as core emits it. */
  text?: string[];
  /** Tool-call messages attributed to the child session. */
  tools?: Message[];
  /** A permission request issued on the child session. */
  request?: Omit<
    UserInputRequest<ToolSelectionOption>,
    'channelId' | 'sessionId'
  >;
  /** The child stays running until the turn is cancelled, then reports its
   *  terminal state asynchronously — like a real sub-agent whose loop unwinds
   *  after the abort. */
  hangsUntilCancel?: boolean;
  /** The answers the client returned for `request`, in order. */
  answers?: SelectedInputOption<ToolSelectionOption>[];
}

export interface MockAgentProps {
  /** Supplied by the harness merge with the factory props. */
  signal?: AbortSignal;
  cwd?: string;
  sessionId?: SessionId;
  /** Adopted by the mock's session, mirroring the factory contract: tearing
   *  the session down aborts the signal the agent was built with. */
  lifetimeController?: AbortController;
  /** Deltas emitted as cumulative ASSISTANT messages under one id. */
  script?: string[];
  /** GENERIC messages emitted on the agent bus before the script. */
  noise?: Message[];
  /** Tool-call lifecycle messages emitted after the noise, before the text. */
  tools?: Message[];
  /** REASONING_DELTA events emitted at the top of the turn, in order. */
  reasoning?: StreamMessageDelta[];
  /** DEFERRED_TASK snapshots of one delegate batch, emitted on the agent bus
   *  in order — core keys every snapshot of a batch under the execution's
   *  channel id, so the fixture does the same. */
  deferred?: Record<string, DeferredTaskSpec>[];
  /** Drives the compaction status flags like core's compaction does. */
  compaction?: 'succeeded' | 'failed';
  /** Context window of the mock model the agent reports. */
  contextWindow?: number;
  /** One entry is consumed per turn's `submitMessage`. */
  contextUsages?: EmittedUsage[];
  /** Keeps `submitMessage` pending until `release` resolves it. */
  hold?: boolean;
  /** Makes `submitMessage` throw with this message, as a failed turn does. */
  failure?: string;
  /** An input request issued after the tool messages, as approvals do. */
  inputRequest?: Omit<UserInputRequest, 'channelId' | 'sessionId'>;
  /** An input request issued before the turn produces any output, so the
   *  turn starts blocked on user action. */
  inputRequestAtStart?: Omit<UserInputRequest, 'channelId' | 'sessionId'>;
  /** Skills preloaded by `loadSkills`, as discovery would return them. */
  skills?: AgentSkill[];
  /** The scripted traffic of delegated tasks, emitted when the turn runs. */
  subagents?: MockSubagent[];
}

const MOCK_MODEL = {
  id: 'mock-model',
  label: 'Mock model',
  contextWindow: 1_000_000,
};

export class MockAgent extends EventEmitter {
  readonly sessionId: SessionId;
  /** The session double whose emitter mirrors core's global emissions. */
  readonly session: Session;
  /** Emits on the process-wide bus under this mock's session id, mirroring
   *  how the engine reaches an agent's session-scoped channel. */
  readonly eventEmitter: SessionEventEmitter;
  /** Mirrors AgentBase's `cwd`: protocol handlers read it back (e.g.
   *  `session/list`). */
  readonly cwd: string;
  readonly received: string[] = [];
  readonly receivedFiles: FilePath[][] = [];
  readonly status = new BitSet<StatusFlag>(StatusFlag.NONE);
  inputAnswer?: SelectedInputOption[];
  cleared = false;
  compacted = false;
  private readonly _config = new Map<ConfigKey, unknown>();
  private readonly _preloadedSkills: AgentSkill[];
  private readonly _skills: StatefulAgentSkill[] = [];
  private _streaming = false;
  private readonly _script: string[];
  private readonly _noise: Message[];
  private readonly _tools: Message[];
  private readonly _reasoning: StreamMessageDelta[];
  private readonly _deferred: Record<string, DeferredTaskSpec>[];
  private readonly _compaction?: MockAgentProps['compaction'];
  private readonly _contextUsages: EmittedUsage[];
  private _hold: boolean;
  private readonly _failure?: string;
  private readonly _inputRequest?: MockAgentProps['inputRequest'];
  private readonly _inputRequestAtStart?: MockAgentProps['inputRequestAtStart'];
  private readonly _subagents: MockSubagent[];
  private _release?: () => void;
  private _pendingInput?: AbortController;
  private readonly _pendingChildSettles: Array<() => void> = [];

  public constructor({
    signal,
    cwd = '',
    sessionId,
    lifetimeController,
    script = [],
    noise = [],
    tools = [],
    reasoning = [],
    deferred = [],
    compaction,
    contextWindow,
    contextUsages = [],
    hold = false,
    failure,
    inputRequest,
    inputRequestAtStart,
    skills = [],
    subagents = [],
  }: MockAgentProps) {
    super();
    this.sessionId = sessionId ?? createSessionId();
    this.eventEmitter = createSessionEventEmitter(this.sessionId);
    this.session = mockSession({
      sessionId: this.sessionId,
      lifetimeController,
    });
    this.cwd = cwd;
    this._script = script;
    this._noise = noise;
    this._tools = tools;
    this._reasoning = reasoning;
    this._deferred = deferred;
    this._compaction = compaction;
    this._contextUsages = [...contextUsages];
    this._hold = hold;
    this._failure = failure;
    this._inputRequest = inputRequest;
    this._inputRequestAtStart = inputRequestAtStart;
    this._subagents = subagents;
    this._preloadedSkills = skills;
    if (contextWindow !== undefined) {
      this._config.set(ConfigKey.MODEL, { ...MOCK_MODEL, contextWindow });
    }
    signal?.addEventListener('abort', () => this.interrupt(), { once: true });
  }

  get streaming(): boolean {
    return this._streaming;
  }

  get skills(): StatefulAgentSkill[] {
    return this._skills;
  }

  /** The mapper reads the active model's context window for `size`. */
  get model(): { id: string; label: string; contextWindow: number } {
    return this.getConfigValue(ConfigKey.MODEL, MOCK_MODEL);
  }

  set model(model: { id: string; label: string; contextWindow: number }) {
    this._config.set(ConfigKey.MODEL, model);
    this.emit(AgentEvents.MODEL_CHANGE, model);
  }

  get reasoningEffort(): ReasoningEffort {
    return this.getConfigValue(
      ConfigKey.REASONING_EFFORT,
      ReasoningEffort.MEDIUM
    );
  }

  get autoApprove(): boolean {
    return this.getConfigValue(ConfigKey.AUTO_APPROVE, false);
  }

  getConfigValue<T>(key: ConfigKey, defaultValue: T): T {
    return (this._config.get(key) ?? defaultValue) as T;
  }

  setConfigValue(key: ConfigKey, value: unknown): void {
    this._config.set(key, value);
    this.emit(AgentEvents.CONFIG_CHANGE, key, value);
  }

  loadSkills(): Promise<boolean> {
    this._preloadedSkills.forEach(skill => this.loadSkill(skill));
    return Promise.resolve(true);
  }

  loadSkill(skill: AgentSkill): void {
    const stateful: StatefulAgentSkill = { ...skill, active: false };
    this._skills.push(stateful);
    this.emit(AgentEvents.SKILL_LOADED, stateful);
  }

  activateSkill(name: string): void {
    const skill = this.requireSkill(name);
    skill.active = true;
    this.emit(AgentEvents.SKILL_ACTIVATED, skill);
  }

  deactivateSkill(name: string): void {
    const skill = this.requireSkill(name);
    skill.active = false;
    this.emit(AgentEvents.SKILL_DEACTIVATED, skill);
  }

  private requireSkill(name: string): StatefulAgentSkill {
    const skill = this._skills.find(candidate => candidate.name === name);
    if (!skill) throw new Error(`Skill \`${name}\` not found`);
    return skill;
  }

  clear(): void {
    this.cleared = true;
  }

  loadMemories(): Promise<boolean> {
    return Promise.resolve(true);
  }

  reportMcpLoadResult(): void {}

  listen(
    event: string | symbol,
    listener: (...args: unknown[]) => void,
    signal?: AbortSignal
  ): () => void {
    this.on(event, listener);
    const detach = (): void => {
      this.off(event, listener);
    };
    signal?.addEventListener('abort', detach, { once: true });
    return detach;
  }

  compact(): Promise<void> {
    this.compacted = true;
    return Promise.resolve();
  }

  async submitMessage(
    message: string,
    options?: { referencedFiles?: FilePath[] }
  ): Promise<void> {
    this.received.push(message);
    this.receivedFiles.push(options?.referencedFiles ?? []);
    this._streaming = true;
    if (this._failure !== undefined) {
      throw new Error(this._failure);
    }
    if (this._inputRequestAtStart) {
      const answer = await this.awaitInputRequest(this._inputRequestAtStart);
      if (answer === undefined) {
        this._streaming = false;
        return;
      }
      this.inputAnswer = answer;
    }
    this._reasoning.forEach(delta =>
      this.emit(AgentEvents.REASONING_DELTA, delta)
    );
    this._noise.forEach(noise => this.emit(AgentEvents.MESSAGE, noise));
    // Tool channels emit on the process-wide bus, not the agent instance, so
    // the mocks mirror that split.
    this._tools.forEach(tool =>
      emitEvent(EventName.AGENT_MESSAGE, this.sessionId, tool)
    );
    if (this._inputRequest && this._tools.length === 0) {
      // An approval flow always has its tool call in flight; when the test
      // only models the request, emit the start message core would have.
      emitEvent(EventName.AGENT_MESSAGE, this.sessionId, {
        type: MessageType.TOOL_CALL,
        id: this._inputRequest.toolCallId ?? 'call-1',
        toolCallId: 'read_file',
        content: 'run ls',
        loading: true,
      } satisfies Message);
    }
    if (this._inputRequest) {
      const answer = await this.awaitInputRequest(this._inputRequest);
      if (answer === undefined) {
        this._streaming = false;
        return;
      }
      this.inputAnswer = answer;
    }
    const usage = this._contextUsages.shift();
    if (usage) {
      // Usage channels emit on the process-wide bus, not the agent instance,
      // so the mock mirrors that split.
      emitEvent(EventName.CONTEXT_USAGE, usage.asSessionId ?? this.sessionId, {
        inputTokens: usage.input,
        outputTokens: usage.output,
      });
    }
    for (const child of this._subagents) {
      if (child.hangsUntilCancel) {
        await this.runHangingSubagent(child);
      } else {
        await runMockSubagent(this.sessionId, child);
      }
    }
    // Core keys every snapshot of one delegate batch under the execution's
    // channel id, so the batch's board keeps a single stable record id.
    this._deferred.forEach(deferredTasks => {
      this.emit(AgentEvents.MESSAGE, {
        type: MessageType.DEFERRED_TASK,
        id: 'deferred-batch',
        deferredTasks,
      } satisfies Message);
    });
    if (this._compaction === 'succeeded') {
      // Mirrors core: flag set first, then the end message, then cleared.
      this.status.set(StatusFlag.COMPACTING_CONTEXT);
      this.emit(AgentEvents.MESSAGE, {
        type: MessageType.GENERIC,
        id: crypto.randomUUID(),
        content:
          'Context window nearing capacity — earlier conversation summarized.',
      });
      this.status.clear(StatusFlag.COMPACTING_CONTEXT);
    }
    if (this._compaction === 'failed') {
      // Mirrors core's catch: the failed bit replaces the compacting bit in
      // one update, then the failure message is emitted.
      this.status.set(StatusFlag.COMPACTING_CONTEXT);
      this.status.update({
        clear: [StatusFlag.COMPACTING_CONTEXT],
        set: [StatusFlag.COMPACTING_CONTEXT_FAILED],
      });
      this.emit(AgentEvents.MESSAGE, {
        type: MessageType.GENERIC,
        id: crypto.randomUUID(),
        failure: true,
        content: 'Context compaction failed: boom',
      });
    }
    let content = '';
    const id = crypto.randomUUID();
    for (const delta of this._script) {
      content += delta;
      this.emit(AgentEvents.MESSAGE, {
        type: MessageType.ASSISTANT,
        id,
        content,
      });
    }
    if (this._hold) {
      // Hold is one-shot: a later release must complete the turn.
      this._hold = false;
      await new Promise<void>(resolve => {
        this._release = resolve;
      });
    }
    this._streaming = false;
  }

  interrupt(): void {
    this.emit(AgentEvents.TURN_INTERRUPTED);
    // Mirrors core: the aborted turn aborts the input request it waits on, so
    // the pending `requestUserInput` rejects instead of blocking forever.
    this._pendingInput?.abort();
    this._release?.();
  }

  /** Resolves a held turn without marking it interrupted. */
  release(): void {
    this._release?.();
  }

  cancelStreaming(): void {
    this._pendingChildSettles.splice(0).forEach(resolve => resolve());
    this.interrupt();
  }

  /** Awaits the scripted input request. An interrupted turn aborts it, which
   *  rejects the promise; like core's approval flow, an aborted request is a
   *  denial that unwinds the turn, so `undefined` ends the script here. */
  private async awaitInputRequest(
    request: NonNullable<MockAgentProps['inputRequest']>
  ): Promise<SelectedInputOption[] | undefined> {
    const abort = new AbortController();
    this._pendingInput = abort;
    try {
      return await requestUserInput({
        ...request,
        sessionId: this.sessionId,
        eventEmitter: createSessionEventEmitter(this.sessionId),
        cancellable: true,
        signal: abort.signal,
      });
    } catch {
      return undefined;
    } finally {
      this._pendingInput = undefined;
    }
  }

  /** Announces the child, then blocks the turn on the cancel: the terminal
   *  event is emitted in a later macrotask, after the turn has already begun
   *  to finish — the race the forwarder's settle window covers. */
  private runHangingSubagent(child: MockSubagent): Promise<void> {
    const childId = createSessionId(child.sessionId);
    const base = {
      sessionId: childId,
      parentSessionId: this.sessionId,
      toolCallId: child.toolCallId ?? 'delegate-call-1',
      title: child.title,
      description: child.goal,
    };
    emitEvent(EventName.SUBAGENT, { ...base, state: SubagentState.RUNNING });
    return new Promise<void>(resolve => {
      this._pendingChildSettles.push(resolve);
    }).then(() => {
      setTimeout(
        () =>
          emitEvent(EventName.SUBAGENT, {
            ...base,
            state: SubagentState.IDLE,
            stopReason: SubagentStopReason.CANCELLED,
          }),
        0
      );
    });
  }
}

async function runMockSubagent(
  parentSessionId: SessionId,
  child: MockSubagent
): Promise<void> {
  const childId = child.sessionId ?? createSessionId();
  const toolCallId = child.toolCallId ?? 'delegate-call-1';
  const base = {
    sessionId: childId,
    parentSessionId,
    toolCallId,
    title: child.title,
    description: child.goal,
  };
  emitEvent(EventName.SUBAGENT, { ...base, state: SubagentState.RUNNING });
  for (const delta of child.reasoning ?? []) {
    emitEvent(EventName.AGENT_REASONING_DELTA, childId, delta);
  }
  let text = '';
  const textId = crypto.randomUUID();
  for (const delta of child.text ?? []) {
    text += delta;
    emitEvent(EventName.AGENT_MESSAGE, childId, {
      type: MessageType.ASSISTANT,
      id: textId,
      content: text,
    });
  }
  child.tools?.forEach(message =>
    emitEvent(EventName.AGENT_MESSAGE, childId, message)
  );
  if (child.request) {
    await requestUserInput({
      ...child.request,
      sessionId: childId,
      eventEmitter: createSessionEventEmitter(childId),
      cancellable: true,
    })
      .then(answer => {
        (child.answers ??= []).push(...answer);
      })
      .catch(() => undefined);
  }
  emitEvent(EventName.SUBAGENT, {
    ...base,
    state: SubagentState.IDLE,
    stopReason:
      child.settle === 'error'
        ? SubagentStopReason.ERROR
        : SubagentStopReason.END_TURN,
  });
}
