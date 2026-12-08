import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // Cada arquivo sobe o próprio banco (PGlite); um teste de RLS pode levar alguns segundos.
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
