import path from 'node:path';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@__testutils__': path.resolve(__dirname, 'src/__testutils__'),
    },
  },
  test: {
    pool: 'forks',
    environment: 'node',
    isolate: false,
    setupFiles: './vitest.setup.ts',
  },
});
