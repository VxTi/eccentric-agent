import { extname } from 'node:path';
import {
  LspLanguage,
  type LspServerDefinition,
  type LspServerName,
} from './types';

const EXTENSION_LANGUAGES: Readonly<Record<string, LspLanguage>> = {
  '.ts': LspLanguage.TYPESCRIPT,
  '.tsx': LspLanguage.TYPESCRIPT_REACT,
  '.js': LspLanguage.JAVASCRIPT,
  '.mjs': LspLanguage.JAVASCRIPT,
  '.cjs': LspLanguage.JAVASCRIPT,
  '.jsx': LspLanguage.JAVASCRIPT_REACT,
  '.py': LspLanguage.PYTHON,
  '.go': LspLanguage.GO,
  '.rs': LspLanguage.RUST,
  '.c': LspLanguage.C,
  '.cpp': LspLanguage.CPP,
  '.cc': LspLanguage.CPP,
  '.cxx': LspLanguage.CPP,
  '.hpp': LspLanguage.CPP,
  '.h': LspLanguage.CPP,
  '.java': LspLanguage.JAVA,
  '.kt': LspLanguage.KOTLIN,
  '.rb': LspLanguage.RUBY,
  '.sh': LspLanguage.SHELL,
  '.bash': LspLanguage.SHELL,
  '.md': LspLanguage.MARKDOWN,
  '.markdown': LspLanguage.MARKDOWN,
  '.json': LspLanguage.JSON,
  '.yaml': LspLanguage.YAML,
  '.yml': LspLanguage.YAML,
  '.html': LspLanguage.HTML,
  '.htm': LspLanguage.HTML,
  '.css': LspLanguage.CSS,
  '.lua': LspLanguage.LUA,
};

// Windows launchers wrap the real binary name with a suffix the table must not see.
const WINDOWS_LAUNCHER_SUFFIX_PATTERN = /\.(?:exe|cmd)$/;

// Insertion order is the stable order of resolveLspLanguagesForServer results.
const SERVER_LANGUAGES: Readonly<
  Record<LspServerName, readonly LspLanguage[]>
> = {
  'typescript-language-server': [
    LspLanguage.TYPESCRIPT,
    LspLanguage.TYPESCRIPT_REACT,
    LspLanguage.JAVASCRIPT,
    LspLanguage.JAVASCRIPT_REACT,
  ],
  vtsls: [
    LspLanguage.TYPESCRIPT,
    LspLanguage.TYPESCRIPT_REACT,
    LspLanguage.JAVASCRIPT,
    LspLanguage.JAVASCRIPT_REACT,
  ],
  tsserver: [
    LspLanguage.TYPESCRIPT,
    LspLanguage.TYPESCRIPT_REACT,
    LspLanguage.JAVASCRIPT,
    LspLanguage.JAVASCRIPT_REACT,
  ],
  pyright: [LspLanguage.PYTHON],
  basedpyright: [LspLanguage.PYTHON],
  pylsp: [LspLanguage.PYTHON],
  'jedi-language-server': [LspLanguage.PYTHON],
  gopls: [LspLanguage.GO],
  'rust-analyzer': [LspLanguage.RUST],
  clangd: [LspLanguage.C, LspLanguage.CPP],
  jdtls: [LspLanguage.JAVA],
  'java-language-server': [LspLanguage.JAVA],
  'kotlin-language-server': [LspLanguage.KOTLIN],
  'ruby-lsp': [LspLanguage.RUBY],
  solargraph: [LspLanguage.RUBY],
  'bash-language-server': [LspLanguage.SHELL],
  'lua-language-server': [LspLanguage.LUA],
  'yaml-language-server': [LspLanguage.YAML],
  'vscode-json-language-server': [LspLanguage.JSON],
  'vscode-html-language-server': [LspLanguage.HTML],
  'vscode-css-language-server': [LspLanguage.CSS],
  marksman: [LspLanguage.MARKDOWN],
};

export function getLanguageFromPath(filePath: string): LspLanguage {
  return (
    EXTENSION_LANGUAGES[extname(filePath).toLowerCase()] ??
    LspLanguage.PLAIN_TEXT
  );
}

export function getLanguageIdFromPath(filePath: string): string {
  return getLanguageFromPath(filePath);
}

export function resolveLspLanguagesForServer(
  server: LspServerDefinition
): LspLanguage[] {
  // `path.basename` ignores backslashes on POSIX, so Windows paths must be
  // split manually to stay cross-platform.
  const separatorIndex = Math.max(
    server.command.lastIndexOf('/'),
    server.command.lastIndexOf('\\')
  );
  const commandName = server.command
    .slice(separatorIndex + 1)
    .toLowerCase()
    .replace(WINDOWS_LAUNCHER_SUFFIX_PATTERN, '');

  const languages: LspLanguage[] = [];
  for (const [serverName, serverLanguages] of Object.entries(
    SERVER_LANGUAGES
  )) {
    if (server.name !== serverName && commandName !== serverName) continue;
    for (const language of serverLanguages) {
      if (!languages.includes(language)) languages.push(language);
    }
  }
  return languages;
}
