import type { ModelMessage, ToolSet } from 'ai';
import type { ModelDefinition } from './models';
import { type SessionId } from './session/common';
import type { StreamMessageDelta } from './stream-blocks';
import { Notifier } from './events';
import {
  type Message,
  BitSet,
  type EventCleanupFn,
} from '@eccentric-agent/utils';
import {
  type MaybePromise,
  isNil,
  isNotNil,
  type Nullable,
  isEmptyArray,
  compact,
} from '@vxti/typed';
import { Session } from './session/session';
import { TaskList } from './tasks';
import { EventEmitter } from 'node:events';
import { ContextCompactor } from './context-compaction';
import { ContextStore } from './context-store';
import { AgentMemory } from './agent-memory';
import { DEFAULT_MODEL } from './models';
import { McpRegistry, type SessionMcpServer } from './mcp';
import { LspRegistry } from './lsp';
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
  MCPS_LOADED = 'mcps-loaded',
  LSP_STATE_CHANGE = 'lsp-state-change',
  CONFIG_CHANGE = 'config-change',
}

export type HookFn<TOut, TIn extends any[] = []> = (...input: TIn) => TOut;
type InferHookReturnType<T> = T extends HookFn<infer Ret, any> ? Ret : never;
type InferHookArgs<T> = any[] & (T extends HookFn<any, infer F> ? F : []);

export const enum HookType {
  SYSTEM_PROMPT_INITIALIZATION = 'system-prompt-init',
  STATUS_UPDATE = 'status-update',
}

interface HookMap {
  [HookType.SYSTEM_PROMPT_INITIALIZATION]: HookFn<MaybePromise<string>>;
  [HookType.STATUS_UPDATE]: HookFn<any, [string]>;
}

interface EventMap {
  [AgentEvents.MESSAGE]: [Message];
  [AgentEvents.REASONING_DELTA]: [StreamMessageDelta];
  [AgentEvents.USER_MESSAGE_SUBMITTED]: [string];
  [AgentEvents.CONVERSATION_SUMMARY]: [string];
  [AgentEvents.TURN_INTERRUPTED]: [];
  [AgentEvents.MODEL_CHANGE]: [ModelDefinition];
  [AgentEvents.CONFIG_CHANGE]: [ConfigKey, AgentConfigMap[ConfigKey]];
  [AgentEvents.SKILL_LOADED]: [AgentSkill];
  [AgentEvents.SKILL_ACTIVATED]: [AgentSkill];
  [AgentEvents.SKILL_DEACTIVATED]: [AgentSkill];
  [AgentEvents.MCPS_LOADED]: [];
  [AgentEvents.LSP_STATE_CHANGE]: [];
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

export interface AgentBaseProps {
  signal: AbortSignal;
  cwd: string;
  /** Fixed session id; a fresh uuid is minted when omitted. */
  sessionId?: SessionId;
  lifetimeController?: AbortController;
  systemPrompt?: string;
  toolset?: ToolSet;
  hooks?: AgentHooks;
  /** Extra MCP servers scoped to this agent instance; never persisted to the
   *  user's config files. */
  mcpServers?: SessionMcpServer[];
}

export abstract class AgentBase extends EventEmitter<EventMap> {
  private _systemPrompt?: string;
  private readonly _taskList: TaskList;
  private readonly _memory: AgentMemory;
  private readonly _mcpRegistry = new McpRegistry();
  private readonly _mcpServers: SessionMcpServer[];
  private readonly _lspRegistry = new LspRegistry(() =>
    this.emit(AgentEvents.LSP_STATE_CHANGE)
  );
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
  protected readonly _notifier: Notifier;
  protected readonly _signal: AbortSignal;

  public readonly session: Session;

  protected _toolset?: ToolSet;
  protected _requestController?: AbortController;
  protected _status: BitSet<StatusFlag> = new BitSet<StatusFlag>(
    StatusFlag.NONE
  );
  public readonly cwd: string;

  protected constructor({
    signal,
    cwd,
    sessionId,
    lifetimeController,
    systemPrompt,
    toolset,
    hooks,
    mcpServers,
  }: AgentBaseProps) {
    super();
    this._signal = signal;
    this.cwd = cwd;
    // Built here so both stay readonly: the agent owns its session, and the
    // `AgentInstance` pair is handed out by the agent factory.
    this.session = new Session({ sessionId, lifetimeController });
    this._memory = new AgentMemory(cwd);
    this._systemPrompt = systemPrompt;
    this._taskList = new TaskList();
    this._context = new ContextStore(cwd);
    this._notifier = new Notifier(this.session);
    this._toolset = toolset;
    this._config = {
      reasoningEffort: ReasoningEffort.MEDIUM,
      model: DEFAULT_MODEL,
      autoApprove: AUTO_APPROVE_DEFAULT_VALUE,
    };
    this._hooks = hooks ?? {};
    this._mcpServers = mcpServers ?? [];
    // Session teardown must not leave MCP child processes behind.
    signal.addEventListener('abort', () => void this._mcpRegistry.close(), {
      once: true,
    });
  }

  /** The session this agent belongs to; its global emissions carry it. */
  public get sessionId(): SessionId {
    return this.session.id;
  }

  public getConfigValue<K extends keyof AgentConfig>(
    key: K,
    defaultValue: AgentConfigMap[K]
  ): AgentConfigMap[K] {
    return this._config[key] ?? defaultValue;
  }

  public setConfigValue<K extends keyof AgentConfig>(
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
  public get onStatusReport(): HookFn<any, [string]> | undefined {
    return this._hooks[HookType.STATUS_UPDATE];
  }

  public get taskList(): TaskList {
    return this._taskList;
  }

  public get memory(): AgentMemory {
    return this._memory;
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

  public set autoApprove(enabled: boolean) {
    this.setConfigValue(ConfigKey.AUTO_APPROVE, enabled);
  }

  public toggleAutoApprove(): boolean {
    this.autoApprove = !this.autoApprove;
    return this.autoApprove;
  }

  /**
   * Subscribes to changes of a single config key. Returns a detach function
   * because the raw `CONFIG_CHANGE` listener is a closure, not the caller's.
   */
  public onConfigChange<K extends keyof AgentConfigMap>(
    key: K,
    listener: (value: AgentConfigMap[K]) => void
  ): EventCleanupFn {
    const handler = (
      changedKey: ConfigKey,
      value: AgentConfigMap[ConfigKey]
    ): void => {
      if (changedKey === key) listener(value as AgentConfigMap[K]);
    };
    this.on(AgentEvents.CONFIG_CHANGE, handler);
    return () => this.off(AgentEvents.CONFIG_CHANGE, handler);
  }

  public get mcpRegistry(): McpRegistry {
    return this._mcpRegistry;
  }

  public get lspRegistry(): LspRegistry {
    return this._lspRegistry;
  }

  public getSkillByName(skillName: SkillName): Nullable<StatefulAgentSkill> {
    return this._skills.get(skillName);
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

  public async loadSkills(): Promise<boolean> {
    try {
      this._status.update({
        set: [StatusFlag.LOADING_SKILLS],
        clear: [StatusFlag.ERROR_LOADING_SKILLS],
      });
      const skills = await discoverSkillFiles(this.cwd, this.session);
      skills.forEach(skill => this.loadSkill(skill));
      return true;
    } catch {
      this._status.update({
        set: [StatusFlag.ERROR_LOADING_SKILLS],
        clear: [StatusFlag.LOADING_SKILLS],
      });
      return false;
    }
  }

  public async loadMcpServers(): Promise<boolean> {
    this._status.update({
      set: [StatusFlag.LOADING_MCPS],
      clear: [StatusFlag.ERROR_LOADING_MCPS],
    });
    try {
      await this._mcpRegistry.load({
        cwd: this.cwd,
        signal: this._signal,
        session: this.session,
        extraServers: this._mcpServers,
      });
      this._status.clear(StatusFlag.LOADING_MCPS);
      this.invalidateSystemPrompt();
      return true;
    } catch {
      this._status.update({
        set: [StatusFlag.ERROR_LOADING_MCPS],
        clear: [StatusFlag.LOADING_MCPS],
      });
      return false;
    } finally {
      this.emit(AgentEvents.MCPS_LOADED);
    }
  }

  public async activateLspServer(name: string): Promise<void> {
    try {
      await this._lspRegistry.activate(name, this.cwd, this._signal);
    } finally {
      this.emit(AgentEvents.LSP_STATE_CHANGE);
    }
  }

  public async startLspServers(): Promise<void> {
    try {
      await this._lspRegistry.activateAll(this.cwd, this._signal);
    } finally {
      this.emit(AgentEvents.LSP_STATE_CHANGE);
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

    return compact(
      skillNamesInHistory.map(name => {
        if (this._skillsInContext.has(name)) return;

        return this.getSkillByName(name);
      })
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
  public cancelStreaming(): void {
    this._requestController?.abort();
    this.status.clear(StatusFlag.STREAMING);
  }
}

export function throwIfAborted(signal: AbortSignal, message: string): void {
  if (signal.aborted) throw new Error(message);
}
