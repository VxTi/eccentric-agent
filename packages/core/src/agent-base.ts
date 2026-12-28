import type { ModelMessage, ToolSet } from 'ai';
import type {
  DisposableFn,
  EmittableMessage,
  Message,
  Optional,
} from '@eccentric-agent/utils';
import {
  BitSet,
  SignalEmitter,
  filterOptionalValues,
  optional,
} from '@eccentric-agent/utils';
import { type MaybePromise, isEmptyArray, isNil, isNotNil } from '@vxti/typed';
import { Logger } from './logger';
import type { ModelDefinition } from './models';
import type { Session } from './session/session';
import {
  createSessionEventEmitter,
  type SessionEventEmitter,
} from './session/session-event-emitter';
import type { StreamMessageDelta } from './stream-blocks';
import { Notifier, type ReasoningText } from './events';
import { TaskList } from './tasks';
import { ContextCompactor } from './context-compaction';
import { ContextStore } from './context-store';
import { AgentMemory } from './agent-memory';
import { DEFAULT_MODEL } from './models';
import {
  constructSkillActivationMessage,
  constructSkillStateReminder,
} from './system-prompt';
import { discoverSkillFiles } from './skills/discovery';
import {
  isActiveSkill,
  type AgentSkill,
  type SkillName,
  type StatefulAgentSkill,
  type StatefulSkillMap,
} from './skills/model';
import { getActivatedSkillsFromModelMessages } from './skills/activated-skills';

const AUTO_APPROVE_DEFAULT_VALUE = true;

export const enum StatusFlag {
  NONE = 0,
  STREAMING = 1 << 0,
  COMPACTING_CONTEXT = 1 << 1,
  COMPACTING_CONTEXT_FAILED = 1 << 2,
  LOADING_SKILLS = 1 << 3,
  ERROR_LOADING_SKILLS = 1 << 4,
  LOADING_MCPS = 1 << 5,
  ERROR_LOADING_MCPS = 1 << 6,
  ERROR_STREAMING = 1 << 7,
  LOADING_MEMORIES = 1 << 8,
  ERROR_LOADING_MEMORIES = 1 << 9,
}

export enum ReasoningEffort {
  NONE = 'none',
  MINIMAL = 'minimal',
  LOW = 'low',
  MEDIUM = 'medium',
  HIGH = 'high',
  EXTRA_HIGH = 'xhigh',
  MAX = 'max',
}

export const enum AgentEvents {
  MODEL_CHANGE = 'model-change',
  MESSAGE_QUEUE_SIZE_CHANGE = 'message-queue-change',
  MESSAGE = 'message-delta',
  REASONING_DELTA = 'reasoning-delta',
  USER_MESSAGE_SUBMITTED = 'user-message-submitted',
  CONVERSATION_SUMMARY = 'conversation-summary',
  TURN_INTERRUPTED = 'turn-interrupted',
  SKILL_LOADED = 'skill-loaded',
  SKILL_ACTIVATED = 'skill-activated',
  SKILL_DEACTIVATED = 'skill-deactivated',
  SKILL_LOAD_FAILED = 'skill-load-failed',
  CONFIG_CHANGE = 'config-change',
}

export type HookFn<TOut, TIn extends any[] = []> = (...input: TIn) => TOut;

export type StatusReportHook = (status: string) => unknown;

type InferHookReturnType<T> = T extends HookFn<infer Ret, any> ? Ret : never;
type InferHookArgs<T> = any[] & (T extends HookFn<any, infer F> ? F : []);

export const enum HookType {
  SYSTEM_PROMPT_INITIALIZATION = 'system-prompt-init',
  STATUS_UPDATE = 'status-update',
}

interface HookMap {
  [HookType.SYSTEM_PROMPT_INITIALIZATION]: HookFn<MaybePromise<string>>;
  [HookType.STATUS_UPDATE]: StatusReportHook;
}

export interface AgentEventMap {
  [AgentEvents.MESSAGE]: [Message];
  [AgentEvents.REASONING_DELTA]: [StreamMessageDelta];
  [AgentEvents.USER_MESSAGE_SUBMITTED]: [prompt: string];
  [AgentEvents.CONVERSATION_SUMMARY]: [summary: string];
  [AgentEvents.TURN_INTERRUPTED]: [];
  [AgentEvents.MODEL_CHANGE]: [newModel: ModelDefinition];
  [AgentEvents.CONFIG_CHANGE]: [
    key: ConfigKey,
    value: AgentConfigMap[ConfigKey],
  ];
  [AgentEvents.SKILL_LOADED]: [skill: AgentSkill];
  [AgentEvents.SKILL_ACTIVATED]: [skill: AgentSkill];
  [AgentEvents.SKILL_DEACTIVATED]: [skill: AgentSkill];
  [AgentEvents.SKILL_LOAD_FAILED]: [];
  [AgentEvents.MESSAGE_QUEUE_SIZE_CHANGE]: [count: number];
}

export enum ConfigKey {
  REASONING_EFFORT = 'reasoningEffort',
  MODEL = 'model',
  AUTO_APPROVE = 'autoApprove',
  IGNORED_FILES = 'ignoredFiles',
}

export interface AgentConfigMap {
  [ConfigKey.REASONING_EFFORT]: ReasoningEffort;
  [ConfigKey.MODEL]: ModelDefinition;
  [ConfigKey.AUTO_APPROVE]: boolean;
  [ConfigKey.IGNORED_FILES]: Set<string>;
}

type AgentConfig = Partial<AgentConfigMap>;
type AgentHooks = Partial<HookMap>;

export interface AgentEventSink {
  emitMessage(message: EmittableMessage): void;
  emitReasoningDelta(text: ReasoningText): void;
}

export interface IAgent {
  readonly session: Session;
  readonly cwd: string;
  readonly context: ContextStore;
  readonly memory: AgentMemory;
  readonly taskList: TaskList;
  readonly notifier: Notifier;
  readonly toolset: ToolSet;
  readonly onStatusReport: StatusReportHook | undefined;
  get autoApprove(): boolean;
  set autoApprove(value: boolean);
  get model(): ModelDefinition;
  set model(model: ModelDefinition);
  readonly events: AgentEventSink;
  readonly skills: AgentSkill[];
  getSkillByName(skillName: SkillName): Optional<StatefulAgentSkill>;
  activateSkill(name: SkillName): void;
  deactivateSkill(name: SkillName): void;
  getConfigValue<K extends keyof AgentConfigMap>(
    key: K,
    defaultValue: AgentConfigMap[K]
  ): AgentConfigMap[K];
  setConfigValue<K extends keyof AgentConfigMap>(
    key: K,
    value: AgentConfigMap[K]
  ): void;
  onConfigChange<K extends keyof AgentConfigMap>(
    key: K,
    listener: (value: AgentConfigMap[K]) => void,
    signal: AbortSignal
  ): DisposableFn;
  listen: SignalEmitter<AgentEventMap>['listen'];
  getSystemPrompt(): Promise<string>;
  interrupt(): void;
}

export interface AbstractAgentProps {
  cwd: string;
  session: Session;
  systemPrompt?: string;
  toolset?: ToolSet;
  hooks?: AgentHooks;
  gitIgnore?: Set<string>;
  logger?: Logger;
  eventEmitter?: SessionEventEmitter;
}

export abstract class AbstractAgent
  extends SignalEmitter<AgentEventMap>
  implements IAgent
{
  private _systemPrompt?: string;
  private readonly _taskList: TaskList;
  private readonly _memory: AgentMemory;
  private readonly _skills: StatefulSkillMap = new Map<
    SkillName,
    StatefulAgentSkill
  >();
  // Skills whose body is present in the conversation history.
  private readonly _skillsInContext = new Set<SkillName>();
  // Skills whose body was already injected mid-turn; reset at each turn boundary because an aborted turn never commits its deliveries.
  private readonly _skillsDeliveredThisTurn = new Set<SkillName>();
  private readonly _config: AgentConfig;
  private readonly _hooks: AgentHooks;

  protected readonly _context: ContextStore;
  protected readonly _contextCompactor = new ContextCompactor();

  protected _toolset?: ToolSet;
  protected _requestController?: AbortController;
  protected _status: BitSet<StatusFlag> = new BitSet<StatusFlag>(
    StatusFlag.NONE
  );

  public readonly notifier: Notifier;
  public readonly eventEmitter: SessionEventEmitter;
  public readonly logger: Logger;
  public readonly session: Session;
  public readonly cwd: string;

  protected constructor({
    cwd,
    session,
    systemPrompt,
    toolset,
    hooks,
    logger,
    eventEmitter,
  }: AbstractAgentProps) {
    super();
    this.cwd = cwd;
    this.session = session;
    this.eventEmitter =
      eventEmitter ?? createSessionEventEmitter(this.session.id);
    this.logger = logger ?? Logger.fromSession(this.session.id);

    this._memory = new AgentMemory(cwd);
    this._systemPrompt = systemPrompt;
    this._taskList = new TaskList();
    this._context = new ContextStore(cwd);
    this.notifier = new Notifier();
    this._toolset = toolset;
    this._config = {
      reasoningEffort: ReasoningEffort.MEDIUM,
      model: DEFAULT_MODEL,
      autoApprove: AUTO_APPROVE_DEFAULT_VALUE,
    };
    this._hooks = hooks ?? {};
  }

  public getConfigValue<K extends keyof AgentConfigMap>(
    key: K,
    defaultValue: AgentConfigMap[K]
  ): AgentConfigMap[K] {
    return this._config[key] ?? defaultValue;
  }

  public setConfigValue<K extends keyof AgentConfigMap>(
    key: K,
    value: AgentConfigMap[K]
  ): void {
    this._config[key] = value;
    this.emit(AgentEvents.CONFIG_CHANGE, key, value);
  }

  public registerHook<T extends HookType>(
    type: T,
    handler: AgentHooks[T]
  ): void {
    this._hooks[type] = handler;
  }

  public executeHook<T extends HookType>(
    type: T,
    ...args: InferHookArgs<AgentHooks[T]>
  ): InferHookReturnType<AgentHooks[T]> {
    // TS can't resolve signatures of the deferred indexed access `AgentHooks[T]`
    // to type-check the spread, so the callee is widened to a plain rest param.
    const hook = this._hooks[type] as HookFn<unknown, unknown[]> | undefined;
    return hook?.(...args) as never;
  }

  /** The registered `STATUS_UPDATE` hook, if any. Only delegated task agents
   *  register one, so its presence marks the agent as a task agent. */
  public get onStatusReport(): StatusReportHook | undefined {
    return this._hooks[HookType.STATUS_UPDATE];
  }

  public get taskList(): TaskList {
    return this._taskList;
  }

  public get memory(): AgentMemory {
    return this._memory;
  }

  public get context(): ContextStore {
    return this._context;
  }

  public get toolset(): ToolSet {
    return this._toolset ?? {};
  }

  public setToolset(toolset: ToolSet): void {
    this._toolset = toolset;
  }

  public get events(): AgentEventSink {
    return this.eventEmitter;
  }

  public get model(): ModelDefinition {
    return this.getConfigValue(ConfigKey.MODEL, DEFAULT_MODEL);
  }

  public set model(model: ModelDefinition) {
    this._config.model = model;
    this.emit(AgentEvents.MODEL_CHANGE, model);
  }

  public get reasoningEffort(): ReasoningEffort {
    return this.getConfigValue(
      ConfigKey.REASONING_EFFORT,
      ReasoningEffort.MEDIUM
    );
  }

  public get autoApprove(): boolean {
    return this.getConfigValue(
      ConfigKey.AUTO_APPROVE,
      AUTO_APPROVE_DEFAULT_VALUE
    );
  }

  public set autoApprove(value: boolean) {
    this.setConfigValue(ConfigKey.AUTO_APPROVE, value);
  }

  public toggleAutoApprove(): boolean {
    const enabled = !this.autoApprove;
    this.setConfigValue(ConfigKey.AUTO_APPROVE, enabled);
    return enabled;
  }

  /**
   * Subscribes to changes of a single config key. Returns a detach function
   * because the raw `CONFIG_CHANGE` listener is a closure, not the caller's.
   */
  public onConfigChange<K extends keyof AgentConfigMap>(
    key: K,
    listener: (value: AgentConfigMap[K]) => void,
    signal: AbortSignal
  ): DisposableFn {
    return this.listen(
      AgentEvents.CONFIG_CHANGE,
      (changedKey: ConfigKey, value: AgentConfigMap[ConfigKey]): void => {
        if (changedKey === key) listener(value as AgentConfigMap[K]);
      },
      signal
    );
  }

  public getSkillByName(skillName: SkillName): Optional<StatefulAgentSkill> {
    return optional(this._skills.get(skillName));
  }

  public get skills(): AgentSkill[] {
    return Array.from(this._skills.values());
  }

  public loadSkill(skill: AgentSkill): void {
    // Every skill starts inactive, ALWAYS skills included: they reach the
    // model through the proactive-use nudge and only gain a body once
    // `use_skill` delivers it.
    const stateful: StatefulAgentSkill = { ...skill, active: false };
    this._skills.set(skill.name, stateful);
    this.invalidateSystemPrompt();
    this.emit(AgentEvents.SKILL_LOADED, stateful);
  }

  public activateSkill(name: SkillName): void {
    this.setSkillActiveState(name, true);
    this.emit(AgentEvents.SKILL_ACTIVATED, this.getSkill(name));
  }

  public deactivateSkill(name: SkillName): void {
    this.setSkillActiveState(name, false);
    this.emit(AgentEvents.SKILL_DEACTIVATED, this.getSkill(name));
  }

  private setSkillActiveState(name: SkillName, active: boolean): void {
    const skill = this.getSkill(name);
    this._skills.set(name, { ...skill, active });
  }

  private getSkill(name: SkillName): AgentSkill {
    const skill = this._skills.get(name);
    if (isNil(skill)) {
      throw new Error(`Skill \`${name}\` not found`);
    }
    return skill;
  }

  /** Reports the outcome of the MCP load the owning `AgentInstance` performed:
   *  the flags and the system prompt are agent state, while the registry and
   *  its lifecycle belong to the instance. */
  public reportMcpLoadResult(succeeded: boolean): void {
    if (succeeded) {
      this._status.clear(
        StatusFlag.LOADING_MCPS,
        StatusFlag.ERROR_LOADING_MCPS
      );
    } else {
      this._status.clear(StatusFlag.LOADING_MCPS);
      this._status.set(StatusFlag.ERROR_LOADING_MCPS);
    }
    this.invalidateSystemPrompt();
  }

  public async loadSkills(): Promise<boolean> {
    try {
      this._status.update({
        set: [StatusFlag.LOADING_SKILLS],
        clear: [StatusFlag.ERROR_LOADING_SKILLS],
      });
      const skills = await discoverSkillFiles(this.cwd, this.eventEmitter);
      skills.forEach(skill => this.loadSkill(skill));
      return true;
    } catch {
      this._status.update({
        set: [StatusFlag.ERROR_LOADING_SKILLS],
        clear: [StatusFlag.LOADING_SKILLS],
      });
      this.emit(AgentEvents.SKILL_LOAD_FAILED);
      return false;
    }
  }

  public async loadMemories(): Promise<boolean> {
    this._status.update({
      set: [StatusFlag.LOADING_MEMORIES],
      clear: [StatusFlag.ERROR_LOADING_MEMORIES],
    });
    try {
      await this._memory.load();
      this.invalidateSystemPrompt();
      this._status.clear(StatusFlag.LOADING_MEMORIES);
      return true;
    } catch {
      this._status.update({
        set: [StatusFlag.ERROR_LOADING_MEMORIES],
        clear: [StatusFlag.LOADING_MEMORIES],
      });
      return false;
    }
  }

  public async getSystemPrompt(): Promise<string> {
    if (isNotNil(this._systemPrompt)) return this._systemPrompt;

    if (!this._hooks[HookType.SYSTEM_PROMPT_INITIALIZATION]) return '';

    const updated = await this.executeHook(
      HookType.SYSTEM_PROMPT_INITIALIZATION
    );
    this._systemPrompt = updated;

    return updated;
  }

  // Invalidates the system prompt. This causes subsequent calls of `getSystemPrompt` to re-invoke
  // the initialization hook, if it exists
  protected invalidateSystemPrompt(): void {
    this._systemPrompt = undefined;
  }

  /**
   * Appends skill activations and deactivations the model has not seen yet,
   * e.g. ones toggled by the user between turns. Must run at a turn boundary
   * so the history stays append-only for the provider's prompt cache.
   */
  protected updateSkillsInContext(): void {
    this._skillsDeliveredThisTurn.clear();
    const activated = this._skills
      .values()
      .filter(
        skill => isActiveSkill(skill) && !this._skillsInContext.has(skill.name)
      )
      .toArray();
    const deactivated = Array.from(this._skillsInContext).filter(
      name => !this.isSkillActive(name)
    );

    const reminder = constructSkillStateReminder({ activated, deactivated });
    if (isNil(reminder)) return;

    this._context.appendUserMessage(reminder);
    activated.forEach(skill => this._skillsInContext.add(skill.name));
    deactivated.forEach(name => this._skillsInContext.delete(name));
  }

  /** Delivers the bodies of skills activated by `use_skill` in `messages` as
   *  trailing hidden user messages for the upcoming step; returns `messages`
   *  untouched when nothing is pending. */
  protected appendPendingSkills(messages: ModelMessage[]): ModelMessage[] {
    const skills = this.getPendingActivatedSkills(messages).filter(
      skill => !this._skillsDeliveredThisTurn.has(skill.name)
    );
    if (isEmptyArray(skills)) return messages;

    skills.forEach(skill => this._skillsDeliveredThisTurn.add(skill.name));
    return [...messages, ...this.makeSkillModelMessages(skills)];
  }

  /** Commits a turn's responses, appending the bodies of skills its `use_skill`
   *  calls activated as trailing hidden user messages. */
  protected appendResponseToContext(messages: ModelMessage[]): void {
    const skills = this.getPendingActivatedSkills(messages);
    this._context.appendResponseMessage([
      ...messages,
      ...this.makeSkillModelMessages(skills),
    ]);
    skills.forEach(skill => this._skillsInContext.add(skill.name));
  }

  /** Skills activated in `messages` whose body is not yet in the conversation
   *  history. Mid-turn deliveries are deliberately not marked as in-context:
   *  the commit that records the responses — a turn's end, or an interrupted
   *  turn's finished steps — must append the body exactly once. */
  private getPendingActivatedSkills(
    messages: ModelMessage[]
  ): StatefulAgentSkill[] {
    const skillNamesInHistory: SkillName[] = [
      ...new Set(getActivatedSkillsFromModelMessages(messages)),
    ];

    return filterOptionalValues(
      skillNamesInHistory.map(name =>
        this._skillsInContext.has(name)
          ? optional<StatefulAgentSkill>()
          : this.getSkillByName(name)
      )
    );
  }

  private makeSkillModelMessages(skills: AgentSkill[]): ModelMessage[] {
    return skills.map(skill => this.makeSkillModelMessage(skill));
  }

  private makeSkillModelMessage(skill: AgentSkill): ModelMessage {
    return {
      role: 'user',
      content: constructSkillActivationMessage(skill),
    };
  }

  private isSkillActive(name: SkillName): boolean {
    const skill = this._skills.get(name);
    return isNotNil(skill) && isActiveSkill(skill);
  }

  protected clearContext(): void {
    this._context.clear();
    this._skillsInContext.clear();
    this._skillsDeliveredThisTurn.clear();
  }

  public get status(): BitSet<StatusFlag> {
    return this._status;
  }

  /**
   * Interrupts the in-flight turn, if any. Steps the turn already finished
   * keep their place in the context; text that was still streaming is
   * discarded and the agent returns to idle, ready for the next message.
   */
  public interrupt(): void {
    this._requestController?.abort();
    this.status.clear(StatusFlag.STREAMING);
  }

  /** Compatibility wrapper until runtime callers migrate to `interrupt`. */
  public cancelStreaming(): void {
    this.interrupt();
  }
}
