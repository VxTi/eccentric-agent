import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { isNil } from '@vxti/typed';
import { type Optional, wrapOptional } from '@eccentric-agent/utils';
import { EnvKey } from '../../constants';
import { Modality, type ModelDefinition } from '../types';

// Local servers expose wildly varying context windows; this is a safe
// placeholder until a real value can be read from the server itself.
const DEFAULT_LOCAL_LLM_CONTEXT_WINDOW = 1 << 16; // 65_536

export function getLocallyHostedModel(): Optional<ModelDefinition> {
  return wrapOptional(() => {
    const host = process.env[EnvKey.LOCAL_LLM_HOST];
    if (isNil(host)) return undefined;

    const provider = createOpenAICompatible({
      name: 'local-llm',
      baseURL: toOpenAiCompatibleBaseUrl(host),
    });

    return {
      id: provider.languageModel('default'),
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
