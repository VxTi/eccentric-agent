import {
  createOpenAICompatible,
  type OpenAICompatibleProvider,
} from '@ai-sdk/openai-compatible';
import { isNil } from '@vxti/typed';
import { type Optional, wrapOptional } from '@eccentric-agent/utils';
import { EnvKey } from '../../constants';
import { Modality, type ModelDefinition } from '../types';

export function getTensorXProvider(): Optional<OpenAICompatibleProvider> {
  return wrapOptional(() => {
    const apiKey = process.env[EnvKey.TENSORX_API_KEY];
    if (isNil(apiKey)) return;

    return createOpenAICompatible({
      name: 'tensorx',
      baseURL: 'https://api.tensorx.ai/v1',
      apiKey,
    });
  });
}

export function getTensorXModels(): Optional<ModelDefinition[]> {
  return wrapOptional(() => {
    const provider = getTensorXProvider();
    if (!provider.hasValue()) return;

    const tensorx = provider.value();

    return [
      {
        id: tensorx('z-ai/glm-5.3-flash'),
        label: 'GLM 5.3 Flash | TensorX',
        contextWindow: 1048576,
        modalities: [Modality.TEXT, Modality.IMAGE],
      },
      {
        id: tensorx('deepseek-v4.1-flash-1017'),
        label: 'DeepSeek v4.1 Flash | TensorX',
        contextWindow: 1048576,
        modalities: [Modality.TEXT, Modality.IMAGE],
      },
    ];
  });
}
