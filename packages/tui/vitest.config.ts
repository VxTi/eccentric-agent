import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    include: ['src/**/*.{test,spec}.?(c|m)[jt]s?(x)'],
    pool: 'forks',
    environment: 'node',
    isolate: true,
    maxWorkers: 8,
    setupFiles: ['../../vitest.setup.ts', './vitest.setup.ts'],
    reporters: [['minimal', { summary: false }]],
  },
});
