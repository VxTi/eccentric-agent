export type LspStatus = 'inactive' | 'starting' | 'active' | 'failed';

export interface LspServerEntry {
  name: string;
  status: LspStatus;
  failure?: string;
  sourcePath?: string;
}

export interface LspServerDefinition {
  name: string;
  command: string;
  args: string[];
  sourcePath: string;
}

export interface Diagnostic {
  range: {
    start: { line: number; character: number };
    end: { line: number; character: number };
  };
  severity?: number;
  message: string;
  source?: string;
  code?: string | number;
  [key: string]: unknown;
}
