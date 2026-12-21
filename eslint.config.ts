// eslint.config.ts
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';
import prettierPlugin from 'eslint-plugin-prettier';
import unusedImports from 'eslint-plugin-unused-imports';
import prettierConfig from './prettier.config';
import importPlugin from 'eslint-plugin-import';
import reactHooksPlugin from 'eslint-plugin-react-hooks';

export default defineConfig([
  // Emitted declaration outputs (gitignored) are not linted.
  { ignores: ['packages/*/dist/**'] },

  // TypeScript recommendations
  ...tseslint.configs.recommendedTypeChecked,
  {
    files: ['**/*.{mts,ts,tsx,js}'],
    ignores: ['**/*.json', '**/*.md', '**/*.cjs', '**/*.mjs'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        // `project` redirects sibling-package imports to their stale dist .d.ts
        // artifacts (tsc -b required after every edit); the project service
        // follows project references from source, like the IDE does.
        projectService: true,
      },
    },
  },

  // Custom setup
  {
    plugins: {
      'react-hooks': reactHooksPlugin as any,
      'unused-imports': unusedImports,
      prettier: prettierPlugin,
      import: importPlugin,
    },
    rules: {
      'prettier/prettier': ['error', prettierConfig],

      'unused-imports/no-unused-imports': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          ignoreRestSiblings: true,
        },
      ],

      'arrow-body-style': 0,
      'prefer-arrow-callback': 0,
      'prefer-template': 2,
      'object-shorthand': ['error', 'always'],

      'react-hooks/exhaustive-deps': 2,

      '@typescript-eslint/no-explicit-any': 0,
      '@typescript-eslint/no-empty-object-type': 0,
      '@typescript-eslint/no-misused-promises': 0,
      '@typescript-eslint/no-unnecessary-type-conversion': 'error',
      '@typescript-eslint/no-unnecessary-condition': 'error',
      '@typescript-eslint/strict-boolean-expressions': [
        'error',
        {
          allowNullableBoolean: true, // We do allow this
          allowNumber: false, // Prevents accidental `!0` checks
          allowString: false, // Prevents not handling empty strings correctly
        },
      ],

      'no-duplicate-imports': 0,
      'import/no-duplicates': 2,

      'max-params': ['error', { max: 4 }],

      'import/export': 2, // No re-exporting the same name
      'import/no-mutable-exports': 2, // Disallow the export of non-constants
      'import/no-self-import': 2, // Prevent a module from importing itself
      'import/no-useless-path-segments': 2, // Prevent unnecessary path segments in import and require statements

      '@typescript-eslint/consistent-type-imports': [
        'error',
        {
          fixStyle: 'inline-type-imports',
          prefer: 'type-imports',
          disallowTypeAnnotations: false,
        },
      ],
    },
  },

  {
    files: ['**/*.test.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-unsafe-assignment': 0,
      '@typescript-eslint/no-unsafe-argument': 0,
    },
  },
]);
