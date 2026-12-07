import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [ react()],
  resolve: {
    tsconfigPaths: true
  },
  test: {
    pool: 'forks',
    environment: 'node',
    isolate: true,
    maxWorkers: 8,
    setupFiles: './vitest.setup.ts',
  },
});
