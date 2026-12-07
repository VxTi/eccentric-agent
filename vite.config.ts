import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tsconfigPaths from 'vite-tsconfig-paths';

export default defineConfig({
  plugins: [tsconfigPaths(), react()],
  test: {
    pool: 'forks',
    environment: 'node',
    isolate: true,
    maxWorkers: 8,
    setupFiles: './vitest.setup.ts',
  },
});
