import type { ToolChannelParams, SomeTool } from './tools/tool-definition';
import type { NotifierChannel } from '../events/notifier';
import type { StepUsage } from '../events/emitters/token-usage';
import {
  hasToolCall,
  type StopCondition,
  streamText,
  tool as createTool,
  type Tool,
  type ToolSet,
} from 'ai';
import * as z from 'zod';
import { isNil, isNotNil } from '@vxti/typed';
import { sleepFor } from '../utils/async-util';
import {
  getModelDefinition,
  type ModelDefinition,
  TaskComplexity,
} from './inference';
import { approveToolUse } from './tools/core';
import { contextCompactionNotice } from './context-compaction';
import { Result } from '../result';
import {
  AgentBase,
  ConfigKey,
  HookType,
  ReasoningEffort,
  throwIfAborted,
} from './agent-base';
import { subAgentTools } from './tools/sub-agent-tools';

const SUB_AGENT_MAX_STEPS = 500;
const RETRY_DELAY_BASE_MS = 1_000;
const RETRY_DELAY_MAX_MS = 30_000;
const AGENT_MAX_LOOP_ITERATIONS = 200;
const APPROVAL_TIMEOUT_MS = 60_000;
const PRIMARY_GOAL_TOOL_NAME = 'complete_goal';
const GOAL_TOOL_STOP_CONDITION = hasToolCall(PRIMARY_GOAL_TOOL_NAME);

export interface SubAgentOptions {
  summary: string;
  goal: string;
  callback: (data: Result<string, Error>) => void;
  signal: AbortSignal;
  channel: NotifierChannel<ToolChannelParams>;
  /** Tools the sub-agent may use. Defaults to the read-only research set. */
  tools?: SomeTool[];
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
  private readonly summary: string;
  private readonly callback: (data: Result<string, Error>) => void;
  private readonly signal: AbortSignal;
  private readonly channel: NotifierChannel<ToolChannelParams>;
  private readonly complexity: TaskComplexity | undefined;
  private readonly tools: SomeTool[];
  private readonly primaryAgent: AgentBase;
  private summaryInterceptor!: (
    message: ToolChannelParams
  ) => ToolChannelParams;
  private modelDefinition!: ModelDefinition;
  private stopConditions!: StopCondition<ToolSet>[];
  private detachPrimaryConfigListener!: () => void;

  constructor({
    goal,
    summary,
    callback,
    signal,
    channel,
    complexity,
    cwd,
    tools = subAgentTools,
    primaryAgent,
  }: SubAgentOptions) {
    super({ signal, cwd });
    this.goal = goal;
    this.summary = summary;
    this.callback = callback;
    this.signal = signal;
    this.channel = channel;
    this.complexity = complexity;
    this.tools = tools;
    this.primaryAgent = primaryAgent;
    this.registerHook(HookType.SYSTEM_PROMPT_INITIALIZATION, () =>
      this.constructSystemPrompt()
    );
  }

  /**
   * Wires the agent to its primary and starts the task loop. Kept out of the
   * constructor so construction stays side-effect free.
   */
  public start(): void {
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

    this.attachSummaryInterceptor();
    this.processAgentTaskLoop()
      .then(result => this.settleAgentTaskResult(Result.Ok(result)))
      .catch((error: Error) => this.settleAgentTaskResult(Result.Error(error)));
  }

  private mirrorPrimaryApprovalConfig(): void {
    this.setConfigValue(ConfigKey.AUTO_APPROVE, this.primaryAgent.autoApprove);
    this.detachPrimaryConfigListener = this.primaryAgent.onConfigChange(
      ConfigKey.AUTO_APPROVE,
      value => this.setConfigValue(ConfigKey.AUTO_APPROVE, value)
    );
  }

  private attachSummaryInterceptor(): void {
    // Preserve the notified message's own `loading`/`failure` state; only the
    // content is decorated with the goal. Forcing `loading: true` here would
    // override the terminal `loading: false` notification core.ts emits when the
    // tool resolves, leaving the aggregated message spinning forever.
    this.summaryInterceptor = message => ({
      ...message,
      content: `\`${this.summary}\` • ${message.content}`,
    });
    this.channel.addInterceptor(this.summaryInterceptor);
  }

  private settleAgentTaskResult(result: Result<string, Error>): void {
    this.detachPrimaryConfigListener();
    this.channel.removeInterceptor(this.summaryInterceptor);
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
        this.channel.notify({
          content: `An error occurred in agent task - ${String(error)}`,
        });
      },
      onStepError: ({ error }) => {
        this.stepFailure = error;
      },
      // Stop immediately after `complete_goal` executes so the loop does not
      // burn an extra turn asking the model what to do next.
      stopWhen: this.stopConditions,
    });

    // Drain the stream without materializing the steps array. Fatal errors
    // surface as `onError`/`onStepError` callbacks (and as error parts inside
    // the stream), not as a rejection of this promise.
    await result.consumeStream();
    this.throwIfAborted();

    const failure = this.stepFailure;
    this.stepFailure = undefined;
    if (isNotNil(failure)) {
      this.channel.notify({
        content: `An error occurred in agent task - ${String(failure)}`,
      });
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
    } catch (error: unknown) {
      if (this.signal.aborted) this.throwIfAborted();
      this.channel.notify({
        content: `Context compaction failed - ${String(error)}`,
      });
    }
  }

  private throwIfAborted(): void {
    throwIfAborted(
      this.signal,
      'Sub-agent aborted before accomplishing its goal.'
    );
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
    return [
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
    ].join('\n');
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
        this.channel.notify({
          content: tool.inputToString({
            input,
            channel: this.channel,
            agent: this,
          }),
        });

        // Sub-agents share the primary agent's approval flow, so delegated
        // tools are gated by the same prompts as inline ones.
        // The sub-agent's signal settles a pending approval prompt on abort,
        // so a cancelled task can never hang on a user who never answers.
        // An unanswered prompt also settles via the 1-minute default timeout,
        // surfacing to the sub-agent as a denial it can report and work around.
        const approvalResult = await approveToolUse({
          tool,
          input,
          channel: this.channel,
          signal: this.signal,
          timeoutMs: APPROVAL_TIMEOUT_MS,
          agent: this,
        });
        if (!approvalResult.approved) {
          return Result.Error(approvalResult.reason);
        }

        const output = await Result.trySafe(() =>
          tool.handle({
            input,
            channel: this.channel,
            signal: this.signal,
            agent: this,
          })
        );
        if (!output.ok) {
          this.channel.notify({
            content: `Failed to invoke tool \`${tool.name}\` - ${output.error}`,
          });
          return output;
        }

        const { data, context = {} } = output.data;

        this.channel.notify({
          content: tool.outputToString({
            output: data,
            channel: this.channel,
            context,
            agent: this,
          }),
          parts: tool.outputToParts?.({
            output: data,
            channel: this.channel,
            context,
            agent: this,
          }),
        });

        // Context stays out of the model window: it exists only to feed
        // `outputToString`/`outputToParts`, as in `tools/core.ts`.
        return data;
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
