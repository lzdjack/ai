import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['*.spec.ts'],
    root: import.meta.dirname,
    testTimeout: 60_000,
    fileParallelism: false,
  },
});
