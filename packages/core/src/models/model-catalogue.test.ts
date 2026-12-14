import { afterEach, describe, expect, it, vi } from 'vitest';
import { getModelCatalog } from './model-catalogue';
import { Modality } from './types';

describe('getModelCatalog', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('excludes the local model when LOCAL_LLM_HOST is unset', () => {
    vi.stubEnv('LOCAL_LLM_HOST', undefined);

    const catalog = getModelCatalog();

    expect(catalog.some(model => model.label === 'Local LLM')).toBe(false);
  });

  it('appends the local model when LOCAL_LLM_HOST is set', () => {
    vi.stubEnv('LOCAL_LLM_HOST', 'http://127.0.0.1:8080');

    const catalog = getModelCatalog();
    const local = catalog.at(-1);

    expect(local?.label).toBe('Local LLM');
    expect(local?.modalities).toEqual([Modality.TEXT]);
  });
});
