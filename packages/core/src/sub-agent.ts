import type { ModelDefinition } from './models/types';
import type { ToolChannelParams, SomeTool } from './tools/tool-definition';
import { NotifierChannel } from './events/notifier';
import { EventName, emitEvent, type SubagentState } from './events';
import { emitMessage } from './events/emitters/messaging';
import type { StepUsage } from './events/emitters/token-usage';
import type { SkillName } from './skills/model';
import {
  hasToolCall,
  type AsyncIterableStream,
  type StopCondition,
  streamText,
  type TextStreamPart,
  tool as createTool,
  type Tool,
  type ToolSet,
} from 'ai';
import * as z from 'zod';
import { isNil, isNotNil } from '@vxti/typed';
import chalk from 'chalk';
import { compact } from 'lodash-es';
import { v7 as uuid } from 'uuid';
import { Color, MessageType, sleepFor, Result } from '@eccentric-agent/utils';
import { getModelDefinition, TaskComplexity } from './inference';
import { approveToolUse, emitToolCallMessage, toRawValue } from './tools/core';
import { contextCompactionNotice } from './context-compaction';
import { AgentBase, ConfigKey, HookType, ReasoningEffort } from './agent-base';
import { subAgentTools } from './tools/sub-agent-tools';
import { constructDelegatedSkillsFragment } from './system-prompt';

const SUB_AGENT_MAX_STEPS = 500;
const RETRY_DELAY_BASE_MS = 1_000;
const RETRY_DELAY_MAX_MS = 30_000;
const AGENT_MAX_LOOP_ITERATIONS = 200;
const APPROVAL_TIMEOUT_MS = 60_000;
const PRIMARY_GOAL_TOOL_NAME = 'complete_goal';
const GOAL_TOOL_STOP_CONDITION = hasToolCall(PRIMARY_GOAL_TOOL_NAME);

export interface SubAgentOptions {
  goal: string;
  /** Human-readable task label shown as the child session's title; defaults
   *  to the goal. */
  title?: string;
  callback: (data: Result<string, Error>) => void;
  signal: AbortSignal;
  channel: NotifierChannel<ToolChannelParams>;
  /**
   * Invoked when the task agent reports its current activity (via
   * `report_task_status`). The delegating scheduler merges the report into
   * the deferred-task record and re-emits it.
   */
  onStatusChange?: (status: string) => void;

  /** Tools the sub-agent may use. Defaults to the read-only research set. */
  tools?: SomeTool[];
  /**
   * Skill names the delegating agent wants this task to follow. Resolved
   * against the primary agent's discovered skills and embedded — with their
   * full bodies — into the system prompt, so the delegator never has to
   * summarize a skill's instructions into the goal.
   */
  skills?: SkillName[];
  /**
   * Complexity tier for model selection. Lets callers route cheap tasks to a
   * smaller model and reserve the larger model for genuinely hard work.
   * Defaults to {@link TaskComplexity.COMPLEX}: a delegated task runs a
   * long tool-driven loop, which is not a job for the cheapest tier.
   */
  complexity?: TaskComplexity;
  cwd: string;
  /**
   * The delegating agent whose config this sub-agent mirrors. Keeps approval
   * behaviour (e.g. auto approve) consistent with the agent the user talks to,
   * including live toggles mid-task.
   */
  primaryAgent: AgentBase;
}

export class SubAgent extends AgentBase {
  private goalAccomplished = false;
  private result: string | undefined;

  /** Model steps completed across all `streamText` calls of this task. */
  private stepCount = 0;
  private consecutiveFailures = 0;
  private lastStepUsage: StepUsage | undefined;
  private stepFailure: unknown;

  private readonly goal: string;
  private readonly title: string;
  /** Public so `report_task_status` can read the hook structurally (and so
   *  the never-internally-read field does not trip `noUnusedLocals`); a
   *  tool-registry module importing this class would create an import cycle. */
  private readonly callback: (data: Result<string, Error>) => void;
  private readonly signal: AbortSignal;
  private readonly channel: NotifierChannel<ToolChannelParams>;
  /** The delegating agent's session, kept for the sub-agent task (15). */
  public readonly parentSessionId: string;
  /**
   * The channel the sub-agent's tools run on: it forwards to the delegating
   * tool's channel but carries the child session id, so emissions made
   * through it (approvals, direct tool emits) are attributed to the child.
   */
  private readonly toolChannel: NotifierChannel<ToolChannelParams>;
  private readonly complexity: TaskComplexity | undefined;
  private readonly tools: SomeTool[];
  private readonly primaryAgent: AgentBase;
  private readonly requestedSkills: SkillName[];
  private modelDefinition!: ModelDefinition;
  private stopConditions!: StopCondition<ToolSet>[];
  private detachPrimaryConfigListener!: () => void;

  constructor({
    goal,
    title,
    onStatusChange,
    callback,
    signal,
    channel,
    complexity,
    cwd,
    tools = subAgentTools,
    skills = [],
    primaryAgent,
  }: SubAgentOptions) {
    super({ signal, cwd, sessionId: uuid() });
    this.goal = goal;
    this.title = title ?? goal;
    this.callback = callback;
    this.signal = signal;
    this.channel = channel;
    this.parentSessionId = channel.session.sessionId;
    this.toolChannel = new NotifierChannel<ToolChannelParams>(
      channel.channelId,
      this,
      message => channel.notify(message)
    );
    this.complexity = complexity;
    this.tools = tools;
    this.requestedSkills = skills;
    this.primaryAgent = primaryAgent;
    this.registerHook(HookType.STATUS_UPDATE, onStatusChange);
    this.registerHook(HookType.SYSTEM_PROMPT_INITIALIZATION, () =>
      this.constructSystemPrompt()
    );
  }

  /**
   * Wires the agent to its primary and starts the task loop. Kept out of the
   * constructor so construction stays side-effect free.
   */
  public start(): void {
    // Announced before any child traffic exists, so consumers can register
    // the child session before routing its updates.
    this.emitSubagentState({ state: 'running' });
    this.modelDefinition = getModelDefinition(
      this.complexity ?? TaskComplexity.MEDIUM
    );
    this.stopConditions = [
      GOAL_TOOL_STOP_CONDITION,
      () => this.stepCount >= SUB_AGENT_MAX_STEPS,
    ];

    this.mirrorPrimaryApprovalConfig();
    this._toolset = this.constructToolset(this.tools);
    this._context.appendUserMessage(this.goal);

    this.processAgentTaskLoop()
      .then(result => this.settleAgentTaskResult(Result.Ok(result)))
      .catch((error: Error) => this.settleAgentTaskResult(Result.Error(error)));
  }

  private emitSubagentState(
    state: Pick<SubagentState, 'state' | 'stopReason'>
  ): void {
    emitEvent(EventName.SUBAGENT, {
      sessionId: this.sessionId,
      parentSessionId: this.parentSessionId,
      toolCallId: this.channel.channelId,
      title: this.title,
      description: this.goal,
      ...state,
    });
  }

  private mirrorPrimaryApprovalConfig(): void {
    this.setConfigValue(ConfigKey.AUTO_APPROVE, this.primaryAgent.autoApprove);
    this.detachPrimaryConfigListener = this.primaryAgent.onConfigChange(
      ConfigKey.AUTO_APPROVE,
      value => this.setConfigValue(ConfigKey.AUTO_APPROVE, value)
    );
  }

  private settleAgentTaskResult(result: Result<string, Error>): void {
    this.detachPrimaryConfigListener();
    this.emitSubagentState({
      state: 'idle',
      stopReason: result.ok
        ? 'end_turn'
        : this.signal.aborted
          ? 'cancelled'
          : 'error',
    });
    this.callback(result);
  }

  private async processAgentTaskLoop(): Promise<string> {
    let iterations = 0;
    while (!this.goalAccomplished) {
      this.throwIfAborted();
      if (this.stepCount >= SUB_AGENT_MAX_STEPS) {
        throw new Error(
          `Agent exceeded its step budget of ${SUB_AGENT_MAX_STEPS} model steps without accomplishing its goal.`
        );
      }
      // Failure iterations consume no steps, so the loop also needs an
      // iteration backstop to terminate on a persistently failing model.
      if (++iterations > AGENT_MAX_LOOP_ITERATIONS) {
        throw new Error(
          `Agent exceeded maximum loop iterations (${AGENT_MAX_LOOP_ITERATIONS}) without accomplishing its goal.`
        );
      }
      await this.runModelStep();
    }
    return this.result ?? '';
  }

  private async runModelStep(): Promise<void> {
    const systemPrompt = await this.getSystemPrompt();
    const result = streamText({
      tools: this._toolset,
      allowSystemInMessages: true,
      model: this.modelDefinition.id,
      messages: [
        { content: systemPrompt, role: 'system' },
        ...this._context.messages,
      ],
      prepareStep: ({ messages }) => ({
        messages: this._context.materialize(messages),
      }),
      abortSignal: this.signal,
      reasoning: ReasoningEffort.MEDIUM,
      onStepEnd: step => {
        this.stepCount++;
        this.lastStepUsage = step.usage;
        this._context.appendResponseMessage(step.response.messages);
      },
      onError: ({ error }) => {
        this.stepFailure = error;
      },
      onStepError: ({ error }) => {
        this.stepFailure = error;
      },
      // Stop immediately after `complete_goal` executes so the loop does not
      // burn an extra turn asking the model what to do next.
      stopWhen: this.stopConditions,
    });

    // Drain the stream without materializing the steps array. The text and
    // reasoning deltas ride the bus under this child's session id, so a
    // capable consumer can present them inside the child session. Fatal
    // errors surface as `onError`/`onStepError` callbacks (and as error parts
    // inside the stream), not as a rejection of this promise.
    await this.forwardStream(result.stream);
    this.throwIfAborted();

    const failure = this.stepFailure;
    this.stepFailure = undefined;
    if (isNotNil(failure)) {
      // Feed the failure back to the model, otherwise the next iteration
      // replays byte-identical messages and deterministically repeats the
      // same failing call until the step budget is exhausted.
      this.pushErrorNotice(
        `The previous step failed with an error: ${String(failure)}. Diagnose the failure and take a different approach instead of repeating the same call.`
      );
      await this.compactContextIfOverloaded();
      await sleepFor(this.retryDelayMs(), this.signal);
      this.consecutiveFailures++;
      return;
    }

    this.consecutiveFailures = 0;
    await this.compactContextIfOverloaded();
  }

  private retryDelayMs(): number {
    return Math.min(
      RETRY_DELAY_BASE_MS * 2 ** this.consecutiveFailures,
      RETRY_DELAY_MAX_MS
    );
  }

  /** Consumes the response stream, emitting assistant text and reasoning as
   *  child-attributed bus events. A thrown stream becomes the step failure
   *  the loop already knows how to feed back and retry. */
  private async forwardStream(
    stream: AsyncIterableStream<TextStreamPart<ToolSet>>
  ): Promise<void> {
    const textBlocks = new Map<string, { id: string; content: string }>();
    const reasoningBlocks = new Map<string, { id: string; content: string }>();
    try {
      for await (const part of stream) {
        switch (part.type) {
          case 'text-start':
            textBlocks.set(part.id, { id: uuid(), content: '' });
            break;
          case 'text-delta': {
            const block = textBlocks.get(part.id);
            const content = (block?.content ?? '') + part.text;
            const id = block?.id ?? uuid();
            textBlocks.set(part.id, { id, content });
            if (content.length > 0) {
              emitMessage(this, { type: MessageType.ASSISTANT, id, content });
            }
            break;
          }
          case 'text-end':
            textBlocks.delete(part.id);
            break;
          case 'reasoning-start':
            reasoningBlocks.set(part.id, { id: uuid(), content: '' });
            break;
          case 'reasoning-delta': {
            const block = reasoningBlocks.get(part.id);
            const content = (block?.content ?? '') + part.text;
            const id = block?.id ?? uuid();
            reasoningBlocks.set(part.id, { id, content });
            if (content.length > 0) {
              emitEvent(EventName.AGENT_REASONING_DELTA, this.sessionId, {
                id,
                content,
              });
            }
            break;
          }
          case 'reasoning-end':
            reasoningBlocks.delete(part.id);
            break;
        }
      }
    } catch (error) {
      this.stepFailure = error;
    }
  }

  private async compactContextIfOverloaded(): Promise<void> {
    const usage = this.lastStepUsage;
    if (
      isNil(usage) ||
      !this._contextCompactor.isThresholdExceeded(
        usage,
        this.modelDefinition.contextWindow
      )
    )
      return;
    try {
      const summary = await this._contextCompactor.summarize(
        this._context.messages,
        this.signal
      );
      this._context.clear();
      this._context.appendUserMessage(contextCompactionNotice(summary));
      // The snapshot predates compaction; keep it from re-triggering on the
      // shrunken history until a fresh step reports occupancy again.
      this.lastStepUsage = undefined;
    } catch (error) {
      if (this.signal.aborted) this.throwIfAborted();
      this.channel.notify({
        loading: false,
        failure: true,
        content: `Context compaction failed: ${String(error)}.`,
      });
    }
  }

  private throwIfAborted(): void {
    if (this.signal.aborted) {
      throw new Error('Sub-agent aborted before accomplishing its goal.');
    }
  }

  private pushErrorNotice(content: string): void {
    const last = this._context.messages[this._context.messages.length - 1];
    // A persistently failing step produces no assistant messages between
    // retries, so without this guard the same notice would grow the context
    // by one message per retry iteration.
    if (last?.role === 'user' && last.content === content) return;
    this._context.appendUserMessage(content);
  }

  private constructSystemPrompt(): string {
    return compact([
      `You are an autonomous agent operating in a tool-driven loop.`,
      ``,
      `## Your goal`,
      this.goal,
      ``,
      `## Operating procedure`,
      `- Each turn, decide on the single next action that advances the goal and call the appropriate tool. Do not stop or wait for further instructions — there is no user to respond to between turns.`,
      `- Inspect tool results carefully. If a tool fails, diagnose the failure and try a different approach rather than repeating the same call.`,
      `- Keep going until the goal is fully accomplished. Returning a plain text response without a tool call does NOT end the loop; only calling \`${PRIMARY_GOAL_TOOL_NAME}\` does.`,
      `- When, and only when, the goal is completely satisfied, call the \`${PRIMARY_GOAL_TOOL_NAME}\` tool with the final result. This terminates the loop.`,
      `- Do not call \`${PRIMARY_GOAL_TOOL_NAME}\` prematurely. If any required step is still pending, continue working.`,
      `- You have a budget of ${SUB_AGENT_MAX_STEPS} model steps in total; work efficiently and avoid redundant calls.`,
      `- Whenever your focus shifts, call \`report_task_status\` with a short, present-tense status (e.g. \`reading files\`, \`running the test suite\`); it is shown next to your task in the delegating task list. Your task displays as Pending until its dependencies finish, so report early and often. Do not use it to signal completion — finishing is signalled by \`${PRIMARY_GOAL_TOOL_NAME}\`.`,
      constructDelegatedSkillsFragment(this.requestedSkills, name =>
        this.primaryAgent.getSkillByName(name)
      ),
    ]).join('\n');
  }

  private constructToolset(tools: SomeTool[]): ToolSet {
    return {
      [PRIMARY_GOAL_TOOL_NAME]: this.constructPrimaryGoalTool(),
      ...Object.fromEntries(
        tools.map((tool: SomeTool) => [
          tool.internalName,
          this.constructTool(tool),
        ])
      ),
    };
  }

  private constructTool(tool: SomeTool): Tool {
    const { inputSchema, description, outputSchema } = tool;

    return createTool({
      description,
      inputSchema,
      outputSchema,
      execute: async (input: unknown) => {
        const toolCallId = uuid();
        // The tool's notices are emitted twice over: stamped under this
        // child's session for consumers that present child sessions, and
        // marked with the child id when forwarded onto the delegating tool's
        // channel for consumers that only render the parent session.
        const channel = this._notifier.subscribe<ToolChannelParams>(
          toolCallId,
          notice => {
            this.toolChannel.notify({
              ...notice,
              childSessionId: this.sessionId,
            });
            emitToolCallMessage(this, tool, { input, toolCallId }, notice);
          }
        );
        const quiet = tool.quiet === true;
        const loadingNotice = tool.inputToString({
          agent: this,
          input,
          channel,
        });

        try {
          // The queued notice goes out before approval, so a permission
          // request never references a tool call the client has not seen;
          // the repeated one announces the start of execution after it.
          if (!quiet) {
            channel.notify({ loading: true, content: loadingNotice });
          }

          const approvalResult = await approveToolUse({
            tool,
            input,
            channel,
            signal: this.signal,
            timeoutMs: APPROVAL_TIMEOUT_MS,
            agent: this,
          });
          if (!approvalResult.approved) {
            channel.notify({
              failure: true,
              loading: false,
              content: approvalResult.reason,
            });
            return Result.Error(approvalResult.reason);
          }

          if (!quiet) {
            channel.notify({ loading: true, content: loadingNotice });
          }

          const output = await Result.trySafe(() =>
            tool.handle({
              input,
              channel,
              signal: this.signal,
              agent: this,
            })
          );
          if (!output.ok) {
            channel.notify({
              loading: false,
              failure: true,
              content: chalk.red(
                `\`${tool.name}\` failed: ${output.error.trim()}`
              ),
            });
            return output;
          }

          const { data: toolOutput, context = {} } = output.data;
          if (!quiet) {
            channel.notify({
              loading: false,
              content: `${chalk.hex(Color.PRIMARY_FG)('→')} ${tool
                .outputToString({
                  agent: this,
                  output: toolOutput,
                  channel,
                  context,
                })
                .trim()}`,
              parts: tool.outputToParts?.({
                agent: this,
                output: toolOutput,
                channel,
                context,
              }),
              output: toRawValue(toolOutput),
            });
          }
          return toolOutput;
        } finally {
          this._notifier.unsubscribe(toolCallId);
        }
      },
    });
  }

  private constructPrimaryGoalTool(): Tool {
    const inputSchema = z.object({
      result: z
        .string()
        .describe('The final result of accomplishing the goal.'),
    });

    return createTool({
      description:
        `Call this tool when, and only when, the goal has been fully accomplished. ` +
        `Goal: ${this.goal}. ` +
        `Provide the final result; this will terminate the agent loop.`,
      inputSchema,
      execute: ({ result }: z.infer<typeof inputSchema>) => {
        this.result = result;
        this.goalAccomplished = true;
        return Result.Ok('Goal marked as accomplished.');
      },
    });
  }
}
