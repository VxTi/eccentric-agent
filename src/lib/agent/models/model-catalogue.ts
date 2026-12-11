import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { compact, isNil, type NonEmptyArray } from '@vxti/typed';
import { type Optional, wrapOptional } from '../../optional';
import { getTensorXModels } from './providers/tensorx';
import { Modality, type ModelDefinition } from './types';

const TEXT_AND_IMAGE: NonEmptyArray<Modality> = [Modality.TEXT, Modality.IMAGE];

const ONE_MILLION = 1_048_576;

export const MODEL_CATALOG = [
  {
    id: 'zai/glm-5.3-flash',
    label: 'GLM 5.3 Flash',
    contextWindow: ONE_MILLION,
    modalities: TEXT_AND_IMAGE,
  },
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

// Placeholder context-window sizes — correct against provider documentation
// before relying on the reported occupancy percentage.
export const DEFAULT_MODEL = MODEL_CATALOG[0];

export type SupportedModel = (typeof MODEL_CATALOG)[number]['id'];

// Local servers expose wildly varying context windows; this is a safe
// placeholder until a real value can be read from the server itself.
const DEFAULT_LOCAL_LLM_CONTEXT_WINDOW = 131_072;

export function getModelCatalog(): readonly ModelDefinition[] {
  const localModelOpt = getLocallyHostedModel();
  const tensorxModelsOpt = getTensorXModels();

  const localModel = localModelOpt.hasValue()
    ? localModelOpt.value()
    : undefined;
  const tensorxModels = tensorxModelsOpt.hasValue()
    ? tensorxModelsOpt.value()
    : [];

  return compact([...MODEL_CATALOG, ...tensorxModels, localModel]);
}

function getLocallyHostedModel(): Optional<ModelDefinition> {
  return wrapOptional(() => {
    const host = process.env.LOCAL_LLM_HOST;
    if (isNil(host)) return undefined;
    return {
      id: createOpenAICompatible({
        name: 'local-llm',
        baseURL: toOpenAiCompatibleBaseUrl(host),
      }).languageModel('default'),
      label: 'Local LLM',
      contextWindow: DEFAULT_LOCAL_LLM_CONTEXT_WINDOW,
      modalities: [Modality.TEXT],
    };
  });
}

// OpenAI-compatible servers (llama.cpp, LM Studio, Ollama) serve their API
// under `/v1`, so a bare host from LOCAL_LLM_HOST needs the path appended.
function toOpenAiCompatibleBaseUrl(host: string): string {
  const trimmed = host.replace(/\/+$/, '');
  return trimmed.endsWith('/v1') ? trimmed : `${trimmed}/v1`;
}
