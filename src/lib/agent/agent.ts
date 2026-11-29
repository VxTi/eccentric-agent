import type { FilePath } from '../types/types';
import {
  type EmittableMessage,
  type Message,
  MessageType,
} from '../types/messages';
import {
  isNil,
  isNonEmptyArray,
  isNonEmptyString,
  isNotNil,
} from '@vxti/typed';
import {
  type AsyncIterableStream,
  isLoopFinished,
  type ModelMessage,
  streamText,
  type TextStreamPart,
  type ToolSet,
} from 'ai';
import chalk from 'chalk';
import { v7 as uuid } from 'uuid';
import { emitPrimaryStepUsage, type StepUsage } from '../events/token-usage';
import { pushEntry, setMessages, store } from '../state';
import { Queue } from '../utils/queue';
import { constructSystemPrompt } from './system-prompt';
import { makeToolSet } from './tools/core';
import {
  AgentBase,
  AgentEvents,
  ConfigKey,
  HookType,
  StatusFlag,
} from './agent-base';
import { contextCompactionNotice } from './context-compaction';
import { retrieveFileExcerpts } from './rag/file-retrieval';
import { toolRegistry } from './tools/registry';

export interface SubmitMessageOptions {
  referencedFiles?: FilePath[];
}

interface QueuedMessage extends SubmitMessageOptions {
  message: string;
}

export class Agent extends AgentBase {
  // Per-turn abort signal: lets the UI interrupt the active request without
  // tearing down the process, which the app-lifetime signal does.
  private readonly _messageQueue: Queue<QueuedMessage> =
    new Queue<QueuedMessage>();
  private _requestController?: AbortController;
  public readonly sessionId: string;

  public constructor(
    appSignal: AbortSignal,
    cwd: string,
    gitIgnore: Set<string> = new Set(),
    sessionId?: string
  ) {
    super({ signal: appSignal, cwd, toolset: {} });
    this.sessionId = sessionId ?? uuid();
    this._toolset = makeToolSet(
      toolRegistry,
      this._notifier,
      this._signal,
      this
    );
    this.setConfigValue(ConfigKey.IGNORED_FILES, gitIgnore);
    this.registerHook(HookType.SYSTEM_PROMPT_INITIALIZATION, () =>
      constructSystemPrompt({
        mcpServers: this.mcpServers,
        cwd: this.cwd,
        gitIgnore: this.getConfigValue(ConfigKey.IGNORED_FILES, new Set()),
        skills: this.skills,
        memories: this.memory.memories,
      })
    );
    appSignal.addEventListener(
      'abort',
      () => this._requestController?.abort(),
      { once: true }
    );
  }

  public clear(): void {
    this.clearContext();
    this.clearMessageQueue();
    this.status.clear(StatusFlag.STREAMING);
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

  /**
   * Interrupts the in-flight turn, if any. The partial response is discarded
   * and the agent returns to idle, ready for the next message.
   */
  public cancelStreaming(): void {
    this._requestController?.abort();
    this.status.clear(StatusFlag.STREAMING);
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
    store.dispatch(pushEntry(message));
    await this.processRequest(message, messageId, options?.referencedFiles);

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
  ): Promise<string | undefined> {
    try {
      return await retrieveFileExcerpts(referencedFiles, message, this.cwd);
    } catch (err: unknown) {
      this.emitMessageEvent({
        type: MessageType.GENERIC,
        failure: true,
        content: `Could not attach referenced files: ${String(err)}`,
      });
      return undefined;
    }
  }

  private async processRequest(
    message: string,
    messageId: string,
    referencedFiles?: FilePath[]
  ): Promise<void> {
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
    const excerpts =
      isNil(referencedFiles) || referencedFiles.length === 0
        ? undefined
        : await this.retrieveExcerpts(message, referencedFiles);

    // Only announced once retrieval succeeded: the user message is re-emitted
    // under the same id, so the store updates it in place.
    if (isNonEmptyArray(referencedFiles) && isNotNil(excerpts)) {
      this.emitMessageEvent({
        type: MessageType.USER,
        id: messageId,
        content: message,
        attachedFiles: referencedFiles,
      });
    }

    try {
      const result = streamText({
        allowSystemInMessages: true,
        abortSignal: controller.signal,
        model: this.model.id,
        messages: [
          { content: await this.getSystemPrompt(), role: 'system' },
          ...(isNil(excerpts)
            ? this._context.messages
            : attachExcerpts(this._context.messages, excerpts)),
        ],
        prepareStep: ({ messages }) => ({
          messages: this._context.materialize(messages),
        }),
        reasoning: this.reasoningEffort,
        tools: this._toolset,
        onStepEnd: step => emitPrimaryStepUsage(step.usage),
        onStepStart: () => {},
        stopWhen: isLoopFinished(),
        onError: ({ error }) => {
          if (controller.signal.aborted) return;

          this.emitMessageEvent({
            type: MessageType.ASSISTANT,
            content: String(error),
          });
        },
      });

      await this.handleResponseStream(result.stream);

      // Interrupted: the partial turn is discarded rather than committed to
      // the context, so the next message starts from the last full response.
      if (controller.signal.aborted) {
        this.finishInterruptedTurn();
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
    } catch (err: unknown) {
      this.status.update({
        clear: [StatusFlag.STREAMING],
        set: [StatusFlag.ERROR_STREAMING],
      });

      if (controller.signal.aborted) {
        this.finishInterruptedTurn();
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
    }

    this.status.clear(StatusFlag.STREAMING);
  }

  private terminateMessageLoadingStates(): void {
    const messages: Message[] = store
      .getState()
      .agent.messages.map(m => ('loading' in m ? { ...m, loading: false } : m));
    store.dispatch(setMessages(messages));
  }

  private finishInterruptedTurn(): void {
    this.emitMessageEvent({
      type: MessageType.GENERIC,
      content: chalk.dim('Interrupted'),
    });

    this.status.clear(StatusFlag.STREAMING);
    this.terminateMessageLoadingStates();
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
    this.status.clear(StatusFlag.STREAMING);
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
    const messages = new Map<string, { content: string; messageId: string }>();

    let reasoning: { id: string; startedAt: number } | undefined;

    // Reasoning is surfaced in the message list: a spinner row while the model
    // thinks, collapsed to the elapsed time once the block ends.
    const finishReasoning = (): void => {
      if (reasoning === undefined) return;
      const seconds = Math.max(
        1,
        Math.round((Date.now() - reasoning.startedAt) / 1000)
      );
      this.emitMessageEvent({
        type: MessageType.REASONING,
        id: reasoning.id,
        loading: false,
        content: `Thought for ${seconds}s`,
      });
    };

    try {
      for await (const part of stream) {
        switch (part.type) {
          case 'text-start':
            messages.set(part.id, { content: '', messageId: uuid() });
            break;
          case 'text-delta': {
            const prev = messages.get(part.id);
            const updated = (prev?.content ?? '') + part.text;
            const messageId = prev?.messageId ?? uuid();

            messages.set(part.id, { content: updated, messageId });

            if (isNonEmptyString(updated)) {
              this.emitMessageEvent({
                type: MessageType.ASSISTANT,
                id: messageId,
                content: updated,
              });
            }
            break;
          }
          case 'text-end': {
            messages.delete(part.id);
            break;
          }
          case 'reasoning-start': {
            const id = uuid();
            reasoning = { id, startedAt: Date.now() };
            this.emitMessageEvent({
              type: MessageType.REASONING,
              id,
              loading: true,
              content: 'Thinking...',
            });
            break;
          }
          /*case 'reasoning-delta': {
            this.emit(AgentEvents.MESSAGE_DELTA, {
              type: MessageType.REASONING,
              id: reasoning!.id,
              loading: false,
              content: `Thinking...\n${part.text}`,
            });
            break;
          }*/
          case 'reasoning-end':
            finishReasoning();
            break;
        }
      }
    } catch (err) {
      finishReasoning();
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

  public setGitIgnored(ignored: Set<string>): void {
    this.setConfigValue(ConfigKey.IGNORED_FILES, ignored);
    this.invalidateSystemPrompt();
  }

  private emitMessageEvent(message: EmittableMessage): void {
    this.emit(AgentEvents.MESSAGE_DELTA, {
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
