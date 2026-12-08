import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // Um arquivo por vez: cada um sobe o próprio PGlite (Postgres em WASM), e vários em paralelo
    // estouram a memória numa máquina de 8 GB.
    fileParallelism: false,
    // Cada arquivo sobe o próprio banco (PGlite); um teste de RLS pode levar alguns segundos.
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
