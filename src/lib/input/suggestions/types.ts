export const enum SuggestionType {
  FILE = 'file',
  COMMAND = 'command',
}

export interface Suggestion {
  value: string;
  // Description shown after a suggestion, when highlighted
  description?: string;

  disabled?: boolean;
  disabledReason?: string;
}

export interface Suggestions {
  type: SuggestionType;
  values: Suggestion[];
}

export type Fn = (...params: any[]) => any;
