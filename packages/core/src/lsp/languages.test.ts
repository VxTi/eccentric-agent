import { describe, expect, it } from 'vitest';
import {
  getLanguageFromPath,
  getLanguageIdFromPath,
  resolveLspLanguagesForServer,
} from './languages';
import { LspLanguage } from './types';

describe('getLanguageFromPath', () => {
  it.each`
    filePath            | language
    ${'src/a.ts'}       | ${LspLanguage.TYPESCRIPT}
    ${'src/a.tsx'}      | ${LspLanguage.TYPESCRIPT_REACT}
    ${'src/a.js'}       | ${LspLanguage.JAVASCRIPT}
    ${'src/a.mjs'}      | ${LspLanguage.JAVASCRIPT}
    ${'src/a.cjs'}      | ${LspLanguage.JAVASCRIPT}
    ${'src/a.jsx'}      | ${LspLanguage.JAVASCRIPT_REACT}
    ${'src/a.py'}       | ${LspLanguage.PYTHON}
    ${'src/a.go'}       | ${LspLanguage.GO}
    ${'src/a.rs'}       | ${LspLanguage.RUST}
    ${'src/a.c'}        | ${LspLanguage.C}
    ${'src/a.cpp'}      | ${LspLanguage.CPP}
    ${'src/a.cc'}       | ${LspLanguage.CPP}
    ${'src/a.cxx'}      | ${LspLanguage.CPP}
    ${'src/a.hpp'}      | ${LspLanguage.CPP}
    ${'src/a.h'}        | ${LspLanguage.CPP}
    ${'src/a.java'}     | ${LspLanguage.JAVA}
    ${'src/a.kt'}       | ${LspLanguage.KOTLIN}
    ${'src/a.rb'}       | ${LspLanguage.RUBY}
    ${'src/a.sh'}       | ${LspLanguage.SHELL}
    ${'src/a.bash'}     | ${LspLanguage.SHELL}
    ${'src/a.md'}       | ${LspLanguage.MARKDOWN}
    ${'src/a.markdown'} | ${LspLanguage.MARKDOWN}
    ${'src/a.json'}     | ${LspLanguage.JSON}
    ${'src/a.yaml'}     | ${LspLanguage.YAML}
    ${'src/a.yml'}      | ${LspLanguage.YAML}
    ${'src/a.html'}     | ${LspLanguage.HTML}
    ${'src/a.htm'}      | ${LspLanguage.HTML}
    ${'src/a.css'}      | ${LspLanguage.CSS}
    ${'src/a.lua'}      | ${LspLanguage.LUA}
    ${'src/a.TS'}       | ${LspLanguage.TYPESCRIPT}
    ${'src/a.PY'}       | ${LspLanguage.PYTHON}
    ${'src/a.txt'}      | ${LspLanguage.PLAIN_TEXT}
    ${'src/a'}          | ${LspLanguage.PLAIN_TEXT}
  `('maps $filePath to $language', ({ filePath, language }) => {
    expect(getLanguageFromPath(filePath)).toBe(language);
  });
});

describe('getLanguageIdFromPath', () => {
  it('returns the LSP languageId string for the path', () => {
    expect(getLanguageIdFromPath('src/a.ts')).toBe('typescript');
    expect(getLanguageIdFromPath('src/a.go')).toBe('go');
    expect(getLanguageIdFromPath('src/a.txt')).toBe('plaintext');
  });
});

describe('resolveLspLanguagesForServer', () => {
  it.each`
    server                                                                                                                            | languages
    ${{ name: 'gopls', command: '/usr/local/bin/gopls' }}                                                                             | ${[LspLanguage.GO]}
    ${{ name: 'anything', command: '/opt/bin/pyright' }}                                                                              | ${[LspLanguage.PYTHON]}
    ${{ name: 'clangd', command: 'clangd' }}                                                                                          | ${[LspLanguage.C, LspLanguage.CPP]}
    ${{ name: 'custom', command: 'C:\\tools\\clangd.exe' }}                                                                           | ${[LspLanguage.C, LspLanguage.CPP]}
    ${{ name: 'custom', command: 'marksman.cmd' }}                                                                                    | ${[LspLanguage.MARKDOWN]}
    ${{ name: 'rust-analyzer', command: 'rust-analyzer' }}                                                                            | ${[LspLanguage.RUST]}
    ${{ name: 'gopls', command: 'gopls' }}                                                                                            | ${[LspLanguage.GO]}
    ${{ name: 'typescript-language-server', command: 'rust-analyzer' }}
    ${[LspLanguage.TYPESCRIPT, LspLanguage.TYPESCRIPT_REACT, LspLanguage.JAVASCRIPT, LspLanguage.JAVASCRIPT_REACT, LspLanguage.RUST]}
    ${{ name: 'mystery-server', command: 'frobnicate' }}                                                                              | ${[]}
  `(
    'resolves $server.name / $server.command to $languages',
    ({ server, languages }) => {
      expect(resolveLspLanguagesForServer(server)).toEqual(languages);
    }
  );
});
