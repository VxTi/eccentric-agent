import path from 'node:path';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@/utils': path.resolve(__dirname, 'src/lib/utils'),
      '@__testutils__': path.resolve(__dirname, 'src/__testutils__'),
    },
  },
  test: {
    pool: 'forks',
    environment: 'node',
    isolate: true,
    maxWorkers: 8,
    setupFiles: './vitest.setup.ts',
  },
});
