import { type NonEmptyArray } from '@vxti/typed';
import type { LanguageModel } from 'ai';

export const enum Modality {
  TEXT = 'text',
  IMAGE = 'image',
}

const TEXT_AND_IMAGE: NonEmptyArray<Modality> = [Modality.TEXT, Modality.IMAGE];

export interface ModelDefinition {
  id: LanguageModel;
  label: string;
  /** Maximum tokens the model's primary context window holds. */
  contextWindow: number;
  /** Input modalities the model accepts. */
  modalities: NonEmptyArray<Modality>;
}

export type DecisionModel =
  | 'typesafe-ai/jev-1.14.0'
  | 'google/gemini-decision-1';

const ONE_MILLION = 1_048_576;

// Placeholder context-window sizes — correct against provider documentation
// before relying on the reported occupancy percentage.
export const DEFAULT_MODEL = {
  id: 'zai/glm-5.3-flash',
  label: 'GLM 5.3 Flash',
  contextWindow: ONE_MILLION,
  modalities: TEXT_AND_IMAGE,
} as const satisfies ModelDefinition;

export const MODEL_CATALOG = [
  DEFAULT_MODEL,
  {
    id: 'deepseek/deepseek-v4.1-flash-1017',
    label: 'DeepSeek v4.1 Flash',
    contextWindow: ONE_MILLION,
    modalities: TEXT_AND_IMAGE,
  },
  {
    id: 'alibaba/qwen3.8-omni-flash',
    label: 'Qwen 3.8 Omni Flash',
    contextWindow: ONE_MILLION,
    modalities: TEXT_AND_IMAGE,
  },
  {
    id: 'openai/gpt-6.1-terra',
    label: 'GPT 6.1 Terra',
    contextWindow: ONE_MILLION,
    modalities: TEXT_AND_IMAGE,
  },
  {
    id: 'openai/gpt-6-luna',
    label: 'GPT-6 Luna Fast',
    contextWindow: ONE_MILLION,
    modalities: TEXT_AND_IMAGE,
  },
  {
    id: 'openai/gpt-6.1-sol',
    label: 'GPT 6.1 Sol',
    contextWindow: ONE_MILLION,
    modalities: TEXT_AND_IMAGE,
  },
  {
    id: 'anthropic/claude-opus-4.6',
    label: 'Claude Opus 4.6',
    contextWindow: ONE_MILLION,
    modalities: TEXT_AND_IMAGE,
  },
  {
    id: 'anthropic/claude-haiku-5.5',
    label: 'Claude Haiku 5.5',
    contextWindow: 1_000_000,
    modalities: TEXT_AND_IMAGE,
  },
  {
    id: 'google/gemini-3-pro',
    label: 'Gemini 3 Pro',
    contextWindow: ONE_MILLION,
    modalities: TEXT_AND_IMAGE,
  },
  {
    id: 'xai/grok-4',
    label: 'Grok 4',
    contextWindow: 256_000,
    modalities: TEXT_AND_IMAGE,
  },
  {
    id: 'deepseek/deepseek-v3.2',
    label: 'DeepSeek v3.2',
    contextWindow: 163_000,
    modalities: [Modality.TEXT],
  },
  {
    id: 'moonshotai/kimi-k3.1-pro',
    label: 'Kimi K3.1',
    contextWindow: ONE_MILLION,
    modalities: TEXT_AND_IMAGE,
  },
  {
    id: 'moonshotai/kimi-k3.1-pro-highspeed',
    label: 'Kimi K3.1 (High-speed)',
    contextWindow: ONE_MILLION,
    modalities: TEXT_AND_IMAGE,
  },
] as const satisfies ModelDefinition[];

export type SupportedModel = (typeof MODEL_CATALOG)[number]['id'];
