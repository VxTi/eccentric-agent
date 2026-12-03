import {
  type Experimental_DecisionQuestion,
  type LanguageModel,
  generateText as aisdkGenerateText,
  Output,
  experimental_decide,
} from 'ai';
import { isNil } from '@vxti/typed';
import type * as z from 'zod';

export enum TaskComplexity {
  SIMPLE = 'simple',
  MEDIUM = 'medium',
  COMPLEX = 'complex',
}

export interface ModelDefinition {
  id: LanguageModel;
  label: string;
  /** Maximum tokens the model's primary context window holds. */
  contextWindow: number;
}

const ONE_MILLION = 1_048_576;

// Placeholder context-window sizes — correct against provider documentation
// before relying on the reported occupancy percentage.
export const DEFAULT_MODEL: ModelDefinition = {
  id: 'zai/glm-5.3-flash',
  label: 'GLM 5.3 Flash',
  contextWindow: ONE_MILLION,
};

export const MODEL_CATALOG: ModelDefinition[] = [
  DEFAULT_MODEL,
  {
    id: 'deepseek/deepseek-v4.1-flash-1017',
    label: 'DeepSeek v4.1 Flash',
    contextWindow: ONE_MILLION,
  },
  {
    id: 'alibaba/qwen3.8-omni-flash',
    label: 'Qwen 3.8 Omni Flash',
    contextWindow: ONE_MILLION,
  },
  { id: 'openai/gpt-5.1', label: 'GPT-5.1', contextWindow: 400_000 },
  {
    id: 'openai/gpt-6-luna-fast',
    label: 'GPT-6 Luna Fast',
    contextWindow: ONE_MILLION,
  },
  {
    id: 'anthropic/claude-opus-4.6',
    label: 'Claude Opus 4.6',
    contextWindow: ONE_MILLION,
  },
  {
    id: 'anthropic/claude-haiku-5.5',
    label: 'Claude Haiku 5.5',
    contextWindow: 1_000_000,
  },
  {
    id: 'google/gemini-3-pro',
    label: 'Gemini 3 Pro',
    contextWindow: ONE_MILLION,
  },
  { id: 'xai/grok-4', label: 'Grok 4', contextWindow: 256_000 },
  {
    id: 'deepseek/deepseek-v3.2',
    label: 'DeepSeek v3.2',
    contextWindow: 163_000,
  },
];

interface GenerateTextProps<T> {
  schema: z.ZodType<T>;
  complexity: TaskComplexity;
  prompt: string;
  systemPrompt: string;
  signal?: AbortSignal;
  /**
   * Overrides the complexity-based model selection. Use when a task needs a
   * specific model regardless of its complexity tier (e.g. a dedicated
   * decision model).
   */
  model?: LanguageModel;
}

export async function generateText<T>({
  schema,
  complexity,
  prompt,
  systemPrompt,
  signal,
  model,
}: GenerateTextProps<T>): Promise<T> {
  const { output } = await aisdkGenerateText({
    prompt,
    output: Output.object({ schema }),
    instructions: {
      role: 'system',
      content: systemPrompt,
    },
    model: model ?? getAppropriateModel(complexity),
    abortSignal: signal,
  });

  return output;
}

export function decide<
  const Questions extends Record<string, Experimental_DecisionQuestion>,
>(...args: Parameters<typeof experimental_decide<Questions>>) {
  return experimental_decide(...args);
}

/** Default decision model for cheap classification calls (`decide`). */
export const DECISION_MODEL_ID = 'typesafe-ai/jev-1.14.0';

const SIMPLE_MODEL_ID = 'zai/glm-5.3-flash';
const COMPLEX_MODEL_ID = 'zai/glm-5.3-flash'; //'alibaba/qwen3.8-omni-flash';

export function getAppropriateModel(complexity: TaskComplexity): LanguageModel {
  return getModelDefinition(complexity).id;
}

export function getModelDefinition(
  complexity: TaskComplexity
): ModelDefinition {
  switch (complexity) {
    case TaskComplexity.SIMPLE:
    case TaskComplexity.MEDIUM:
      return modelInCatalog(SIMPLE_MODEL_ID);
    case TaskComplexity.COMPLEX:
      return modelInCatalog(COMPLEX_MODEL_ID);
  }
}

function modelInCatalog(id: string): ModelDefinition {
  const definition = MODEL_CATALOG.find(model => model.id === id);
  if (isNil(definition)) {
    throw new Error(`Model \`${id}\` is not in the catalog.`);
  }
  return definition;
}
