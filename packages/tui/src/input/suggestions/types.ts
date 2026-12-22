export const enum SuggestionType {
  FILE = 'file',
  COMMAND = 'command',
}

interface ISuggestion {
  value: string;
  description?: string; // Description shown after a suggestion, when highlighted
}

interface DisabledSuggestion extends ISuggestion {
  disabled: true;
  disabledReason: string;
}

interface EnabledSuggestion extends ISuggestion {
  disabled?: never;
  disabledReason?: never;
}

export type Suggestion = DisabledSuggestion | EnabledSuggestion;

export interface Suggestions {
  type: SuggestionType;
  values: Suggestion[];
}
