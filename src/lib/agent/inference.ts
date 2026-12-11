import {
  type Experimental_DecisionQuestion,
  type LanguageModel,
  generateText as aisdkGenerateText,
  Output,
  experimental_decide,
} from 'ai';
import { isNil } from '@vxti/typed';
import type * as z from 'zod';
import { type SupportedModel, getModelCatalog } from './models/model-catalogue';
import { type DecisionModel, type ModelDefinition } from './models/types';

export enum TaskComplexity {
  SIMPLE = 'simple',
  MEDIUM = 'medium',
  COMPLEX = 'complex',
}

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
>(
  args: Omit<Parameters<typeof experimental_decide<Questions>>[0], 'model'> & {
    model: DecisionModel;
  }
) {
  return experimental_decide(args);
}

/** Default decision model for cheap classification calls (`decide`). */
export const DECISION_MODEL_ID: DecisionModel = 'typesafe-ai/jev-1.14.0';

const SIMPLE_MODEL_ID: SupportedModel = 'zai/glm-5.3-flash';
const COMPLEX_MODEL_ID: SupportedModel = 'zai/glm-5.3-flash'; //'alibaba/qwen3.8-omni-flash';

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
  const definition = getModelCatalog().find(model => model.id === id);
  if (isNil(definition)) {
    throw new Error(`Model \`${id}\` is not in the catalog.`);
  }
  return definition;
}
