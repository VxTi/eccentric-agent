import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    pool: 'forks',
    environment: 'node',
    isolate: false,
    setupFiles: './vitest.setup.ts',
  },
});
