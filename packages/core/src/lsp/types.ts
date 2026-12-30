export type LspServerName = string & {};

export enum LspServerStatus {
  ACTIVE = 'active',
  FAILED = 'failed',
  STARTING = 'starting',
  INACTIVE = 'inactive',
}

export interface LspServerDefinition {
  name: LspServerName;
  command: string;
  args: string[];
  sourcePath: string;
}

export interface StatefulLspServer extends LspServerDefinition {
  status: LspServerStatus;
  failure?: string;
}

export type DisabledLspConfig = Pick<
  LspServerDefinition,
  'name' | 'sourcePath'
>;

export type LspInitFailure = Pick<
  LspServerDefinition,
  'name' | 'sourcePath'
> & {
  reason: string;
};

export interface DiscoveredLspServers {
  servers: LspServerDefinition[];
  failures: LspInitFailure[];
  disabled: DisabledLspConfig[];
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

// LSP languageId strings follow VS Code's official language identifier table
// (microsoft/vscode-docs, docs/languages/identifiers); 'kotlin' is not a VS Code
// builtin but is the de-facto id used by kotlin-language-server.
export enum LspLanguage {
  TYPESCRIPT = 'typescript',
  TYPESCRIPT_REACT = 'typescriptreact',
  JAVASCRIPT = 'javascript',
  JAVASCRIPT_REACT = 'javascriptreact',
  PYTHON = 'python',
  GO = 'go',
  RUST = 'rust',
  C = 'c',
  CPP = 'cpp',
  JAVA = 'java',
  KOTLIN = 'kotlin',
  RUBY = 'ruby',
  SHELL = 'shellscript',
  MARKDOWN = 'markdown',
  JSON = 'json',
  YAML = 'yaml',
  HTML = 'html',
  CSS = 'css',
  LUA = 'lua',
  PLAIN_TEXT = 'plaintext',
}
