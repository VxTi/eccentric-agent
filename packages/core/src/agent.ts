import {
  type EmittableMessage,
  type FilePath,
  MessageType,
  Queue,
} from '@eccentric-agent/utils';
import {
  isNil,
  isNonEmptyArray,
  isNonEmptyString,
  isNotNil,
  type Nullable,
} from '@vxti/typed';
import {
  type AsyncIterableStream,
  isLoopFinished,
  type ModelMessage,
  smoothStream,
  streamText,
  type TextStreamPart,
  type ToolSet,
} from 'ai';
import chalk from 'chalk';
import { v7 as uuid } from 'uuid';
import {
  AgentBase,
  AgentEvents,
  ConfigKey,
  HookType,
  StatusFlag,
} from './agent-base';
import {
  contextCompactionNotice,
  generateConversationSummary,
  shouldGenerateConversationSummary,
} from './context-compaction';
import type { StepUsage } from './events';
import { Logger } from './logger';
import type { SessionMcpServer } from './mcp/registry';
import { type SessionId } from './session/common';
import { type Session } from './session/session';
import { type FileSnippet, retrieveFileExcerpts } from './rag/file-retrieval';
import { aggregateStreamDelta, type StreamMessageDelta } from './stream-blocks';
import { constructSystemPrompt } from './system-prompt';
import { makeToolSet } from './tools/core';
import { toolRegistry } from './tools/registry';

const STREAMING_LINES_PER_SECOND = 10;
const STREAMING_LINES_INTERVAL_MS = 1000 / STREAMING_LINES_PER_SECOND;

const TRANSFORM_STREAM = smoothStream({
  chunking: 'line',
  delayInMs: STREAMING_LINES_INTERVAL_MS,
});

export interface SubmitMessageOptions {
  referencedFiles?: FilePath[];
}

interface QueuedMessage extends SubmitMessageOptions {
  message: string;
}

interface AgentProps {
  signal: AbortSignal;
  cwd: string;
  gitIgnore?: Set<string>;
  sessionId?: SessionId;
  lifetimeController?: AbortController;
  mcpServers?: SessionMcpServer[];
}

export interface AgentInstance {
  agent: Agent;
  session: Session;
  logger: Logger;
}

export type AgentInstanceFactory = (props: AgentProps) => AgentInstance;

/** The default factory: one `Agent` with the session its constructor built. */
export function createAgentInstance(props: AgentProps): AgentInstance {
  const agent = new Agent(props);
  return {
    agent,
    session: agent.session,
    logger: Logger.fromSession(agent.session.id),
  };
}

export class Agent extends AgentBase {
  // Per-turn abort signal: lets the UI interrupt the active request without
  // tearing down the process, which the app-lifetime signal does.
  private readonly _messageQueue: Queue<QueuedMessage> =
    new Queue<QueuedMessage>();

  private _conversationSummary: Nullable<string>;
  private _conversationSummaryController = new AbortController();

  public constructor({
    sessionId,
    lifetimeController,
    signal,
    gitIgnore = new Set(),
    cwd,
    mcpServers,
  }: AgentProps) {
    super({
      sessionId,
      lifetimeController,
      signal,
      cwd,
      toolset: {},
      mcpServers,
    });
    this._toolset = makeToolSet(
      toolRegistry,
      this._notifier,
      this._signal,
      this
    );
    this.setConfigValue(ConfigKey.IGNORED_FILES, gitIgnore);
    this.registerHook(HookType.SYSTEM_PROMPT_INITIALIZATION, () =>
      constructSystemPrompt({
        mcpServers: this.mcpRegistry.servers,
        cwd: this.cwd,
        gitIgnore: this.getConfigValue(ConfigKey.IGNORED_FILES, new Set()),
        skills: this.skills,
        memories: this.memory.memories,
      })
    );
    signal.addEventListener('abort', () => this._requestController?.abort(), {
      once: true,
    });
  }

  public clear(): void {
    this.clearContext();
    this.clearMessageQueue();
    this.status.clear(StatusFlag.STREAMING);
    this._conversationSummary = undefined;
    this._conversationSummaryController.abort();
    this._conversationSummaryController = new AbortController();
  }

  public get conversationSummary(): Nullable<string> {
    return this._conversationSummary;
  }

  /**
   * Compacts the context window on demand, regardless of occupancy: the
   * conversation is summarized and the history replaced by that summary.
   */
  public compact(): Promise<void> {
    return this.compactContext(
      this._signal,
      'Context compacted — earlier conversation summarized.'
    );
  }

  public get streaming(): boolean {
    return this.status.has(StatusFlag.STREAMING);
  }

  public async submitMessage(
    message: string,
    options?: SubmitMessageOptions
  ): Promise<void> {
    // A turn is already running: queue the message and let the active turn
    // drain it once it finishes, preserving submission order.
    if (this.streaming) {
      this.queueMessage(message, options?.referencedFiles);
      return;
    }

    const messageId = uuid();
    this.emitMessageEvent({
      type: MessageType.USER,
      id: messageId,
      content: message,
    });

    this.updateSkillsInContext();
    this._context.appendUserMessage(message);
    this.emit(AgentEvents.USER_MESSAGE_SUBMITTED, message);
    await this.processRequest({
      message,
      messageId,
      referencedFiles: options?.referencedFiles,
    });

    const next = this.getNextMessageInQueue();
    if (isNotNil(next)) {
      await this.submitMessage(next.message, {
        referencedFiles: next.referencedFiles,
      });
    }
  }

  // Retrieval only ever decorates the request being sent; failures are surfaced
  // as a message rather than aborting the turn, since the caller submits with
  // `void` and an unhandled rejection would take down the TUI.
  private async retrieveExcerpts(
    message: string,
    referencedFiles: FilePath[]
  ): Promise<Nullable<FileSnippet>> {
    return await retrieveFileExcerpts(referencedFiles, message, this.cwd).catch(
      (err: unknown) => {
        this.emitMessageEvent({
          type: MessageType.GENERIC,
          failure: true,
          content: `Could not attach referenced files: ${String(err)}`,
        });
        return undefined;
      }
    );
  }

  private async processRequest(props: {
    message: string;
    messageId: string;
    referencedFiles?: FilePath[];
  }): Promise<void> {
    const { message, messageId, referencedFiles } = props;
    // Created before the loading flag flips so a `cancel()` racing in right
    // after the status change still finds a controller to abort.
    const controller = new AbortController();
    this._requestController = controller;
    this.status.update({
      set: [StatusFlag.STREAMING],
      clear: [StatusFlag.ERROR_STREAMING],
    });

    // Retrieved after the streaming flag is set: file reads can take long
    // enough for a second submission to arrive, and that must queue.
    const attachments = isNonEmptyArray(referencedFiles)
      ? await this.retrieveExcerpts(message, referencedFiles)
      : undefined;

    // Only announced once retrieval succeeded: the user message is re-emitted
    // under the same id, so the store updates it in place.
    if (isNonEmptyArray(referencedFiles) && isNotNil(attachments)) {
      this.emitMessageEvent({
        type: MessageType.USER,
        id: messageId,
        content: message,
        attachedFiles: referencedFiles,
      });
    }

    // Response messages of steps the SDK has already finished. Committed when
    // the turn is interrupted so a resumed turn continues from their tool
    // results instead of replaying the calls; unused on a clean finish.
    const finishedStepMessages: ModelMessage[] = [];

    try {
      const result = streamText({
        allowSystemInMessages: true,
        abortSignal: controller.signal,
        model: this.model.id,
        experimental_transform: TRANSFORM_STREAM,
        messages: [
          { content: await this.getSystemPrompt(), role: 'system' },
          ...(isNil(attachments)
            ? this._context.messages
            : attachExcerpts(this._context.messages, attachments)),
        ],
        prepareStep: ({ messages }) => ({
          messages: this.appendPendingSkills(
            this._context.materialize(messages)
          ),
        }),
        reasoning: this.reasoningEffort,
        tools: this._toolset,
        onStepEnd: ({ response, usage }) => {
          this.session.eventEmitter.emitResponseTokens({
            output: usage.outputTokens ?? 0,
          });
          this.session.eventEmitter.emitContextUsage({
            input: usage.inputTokens ?? 0,
            output: usage.outputTokens ?? 0,
          });
          finishedStepMessages.push(...response.messages);
        },
        onStepStart: () => {},
        stopWhen: isLoopFinished(),
        onError: ({ error }) => {
          if (controller.signal.aborted) return;

          this.emitMessageEvent({
            type: MessageType.ASSISTANT,
            content: String(error),
          });
        },

        providerOptions: {
          gateway: {
            order: ['cerebras'],
          },
        },
      });

      await this.handleResponseStream(result.stream);

      // Interrupted: finished steps are committed so a resumed turn continues
      // from their tool results; text that was still streaming is discarded.
      if (controller.signal.aborted) {
        this.finishInterruptedTurn(finishedStepMessages);
        return;
      }

      const steps = await result.steps;
      this.appendResponseToContext(
        steps.flatMap(step => step.response.messages)
      );
      const finalStep = await result.finalStep;
      // The final step's occupancy snapshot was already emitted by
      // `onStepEnd`, which fires for every step including the last one.
      await this.compactContextIfOverloaded(finalStep.usage, controller.signal);

      if (isNil(this._conversationSummary)) {
        this.generateConversationSummaryDeferred(message);
      }
    } catch (err: unknown) {
      this.status.update({
        clear: [StatusFlag.STREAMING],
        set: [StatusFlag.ERROR_STREAMING],
      });

      if (controller.signal.aborted) {
        this.finishInterruptedTurn(finishedStepMessages);
        return;
      }

      this.emitMessageEvent({
        type: MessageType.GENERIC,
        failure: true,
        content: `Something went wrong whilst responding: ${String(err)}`,
      });
      return;
    } finally {
      this._requestController = undefined;
      this.status.clear(StatusFlag.STREAMING);
    }
  }

  private generateConversationSummaryDeferred(prompt: string): void {
    // A tiny prompt describes the conversation better than a model call would.
    if (
      isNonEmptyString(prompt, true) &&
      !shouldGenerateConversationSummary(prompt)
    ) {
      this._conversationSummary = prompt.trim();
      this.emit(AgentEvents.CONVERSATION_SUMMARY, this._conversationSummary);
      return;
    }

    void generateConversationSummary(
      this._context.messages,
      this._conversationSummaryController.signal
    )
      .then(title => {
        if (!isNonEmptyString(title)) return;
        this._conversationSummary = title;
        this.emit(AgentEvents.CONVERSATION_SUMMARY, title);
      })
      .catch(() => {});
  }

  private finishInterruptedTurn(finishedStepMessages: ModelMessage[]): void {
    this.appendResponseToContext(finishedStepMessages);
    this.emitMessageEvent({
      type: MessageType.GENERIC,
      content: chalk.dim('Interrupted'),
    });

    this.status.clear(StatusFlag.STREAMING);
    this.emit(AgentEvents.TURN_INTERRUPTED);
  }

  private async compactContextIfOverloaded(
    usage: StepUsage,
    signal: AbortSignal
  ): Promise<void> {
    if (
      !this._contextCompactor.isThresholdExceeded(
        usage,
        this.model.contextWindow
      )
    )
      return;
    // STREAMING stays set: compaction is still turn work, and clearing it
    // here reports the agent as idle while the summarizer runs.
    await this.compactContext(
      signal,
      'Context window nearing capacity — earlier conversation summarized.'
    );
  }

  private async compactContext(
    signal: AbortSignal,
    successMessage: string
  ): Promise<void> {
    this.status.update({
      clear: [StatusFlag.COMPACTING_CONTEXT_FAILED],
      set: [StatusFlag.COMPACTING_CONTEXT],
    });
    try {
      const summary = await this._contextCompactor.summarize(
        this._context.messages,
        signal
      );
      this.clearContext();
      this._context.appendUserMessage(contextCompactionNotice(summary));
      this.emitMessageEvent({
        type: MessageType.GENERIC,
        content: chalk.dim(successMessage),
      });
    } catch (error: unknown) {
      if (signal.aborted) return;

      this.status.update({
        clear: [StatusFlag.COMPACTING_CONTEXT],
        set: [StatusFlag.COMPACTING_CONTEXT_FAILED],
      });

      this.emitMessageEvent({
        type: MessageType.GENERIC,
        failure: true,
        content: `Context compaction failed: ${String(error)}`,
      });
    } finally {
      this.status.clear(StatusFlag.COMPACTING_CONTEXT);
    }
  }

  private async handleResponseStream(
    stream: AsyncIterableStream<TextStreamPart<ToolSet>>
  ): Promise<void> {
    const messages = new Map<string, StreamMessageDelta>();

    // Reasoning is surfaced in the info bar via AGENT_REASONING, not as a
    // message row. The text itself is forwarded on REASONING_DELTA with the
    // accumulated content under a stable block id (the same accumulated-content
    // pattern as MESSAGE) so consumers such as ACP can reuse their per-id
    // suffix-diff logic.
    const reasoningBlocks = new Map<string, { id: string; content: string }>();
    let reasoningActive = false;
    const stopReasoning = (): void => {
      if (!reasoningActive) return;
      reasoningActive = false;
      this.session.eventEmitter.emitReasoningState({ active: reasoningActive });
    };

    try {
      for await (const part of stream) {
        switch (part.type) {
          case 'text-start':
            messages.set(part.id, { id: uuid(), content: '' });
            break;
          case 'text-delta': {
            const { id: messageId, content } = aggregateStreamDelta(
              messages,
              part.id,
              part.text
            );

            if (isNonEmptyString(content)) {
              this.emitMessageEvent({
                type: MessageType.ASSISTANT,
                id: messageId,
                content,
              });
            }
            break;
          }
          case 'text-end': {
            messages.delete(part.id);
            break;
          }
          case 'reasoning-start':
            reasoningActive = true;
            reasoningBlocks.set(part.id, { id: uuid(), content: '' });
            this.session.eventEmitter.emitReasoningState({
              active: reasoningActive,
            });
            break;
          case 'reasoning-delta': {
            const { id, content } = aggregateStreamDelta(
              reasoningBlocks,
              part.id,
              part.text
            );

            if (isNonEmptyString(content)) {
              this.emit(AgentEvents.REASONING_DELTA, { id, content });
            }
            break;
          }
          case 'reasoning-end':
            reasoningBlocks.delete(part.id);
            stopReasoning();
            break;
        }
      }
      stopReasoning();
    } catch (err) {
      stopReasoning();
      // An interrupted turn is not an error; `processRequest` reports it.
      if (this._requestController?.signal.aborted) return;
      this.emitMessageEvent({
        type: MessageType.GENERIC,
        failure: true,
        content: `Something went wrong whilst responding: ${String(err)}`,
      });

      this.status.update({
        clear: [StatusFlag.STREAMING],
        set: [StatusFlag.ERROR_STREAMING],
      });
    }
  }

  public get messageQueue(): Queue<QueuedMessage> {
    return this._messageQueue;
  }

  public queueMessage(message: string, referencedFiles?: FilePath[]): void {
    this._messageQueue.enqueue({ message, referencedFiles });
    this.emit(
      AgentEvents.MESSAGE_QUEUE_SIZE_CHANGE,
      this._messageQueue.remaining()
    );
  }

  protected getNextMessageInQueue(): QueuedMessage | undefined {
    const next = this._messageQueue.dequeue();
    if (isNotNil(next)) {
      this.emit(
        AgentEvents.MESSAGE_QUEUE_SIZE_CHANGE,
        this._messageQueue.remaining()
      );
    }
    return next;
  }

  public clearMessageQueue() {
    const remaining = this._messageQueue.remaining();
    this._messageQueue.clear();
    if (remaining > 0) this.emit(AgentEvents.MESSAGE_QUEUE_SIZE_CHANGE, 0);
  }

  private emitMessageEvent(message: EmittableMessage): void {
    this.emit(AgentEvents.MESSAGE, {
      ...message,
      id: message.id ?? uuid(),
    });
  }
}

// The excerpts live on the request payload only: the stored context keeps the
// plain single-part message, so they never reach history or the UI.
function attachExcerpts(
  messages: readonly ModelMessage[],
  excerpts: string
): ModelMessage[] {
  const last = messages.at(-1);
  if (isNil(last) || last.role !== 'user' || typeof last.content !== 'string') {
    return messages.slice();
  }

  return [
    ...messages.slice(0, -1),
    {
      ...last,
      content: [
        { type: 'text', text: last.content },
        { type: 'text', text: excerpts },
      ],
    },
  ];
}
