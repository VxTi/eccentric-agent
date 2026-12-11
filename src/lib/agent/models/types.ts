import type { NonEmptyArray } from '@vxti/typed';
import type { LanguageModel } from 'ai';

export const enum Modality {
  TEXT = 'text',
  IMAGE = 'image',
}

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
