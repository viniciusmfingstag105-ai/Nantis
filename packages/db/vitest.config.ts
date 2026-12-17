import { defineConfig } from 'vitest/config';

// Suíte do banco estável numa máquina de 8 GB (veja docs/plans/etapa-1.md, "Memória dos testes").
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // Um único processo, um arquivo por vez: cada arquivo sobe um PGlite (~320 MB) e o reaproveita
    // entre os testes (resetDatabase). Vários ao mesmo tempo estouram a memória.
    pool: 'forks',
    maxWorkers: 1,
    fileParallelism: false,
    // O compilador otimizador de WASM do V8 (TurboFan) pede centenas de MB de memória nativa ao
    // otimizar o PGlite e derruba o worker com "Fatal process out of memory: Zone". Só o compilador
    // básico (Liftoff) basta. `--no-wasm-tier-up` não resolve no Node 24 (tiering dinâmico).
    execArgv: ['--liftoff-only', '--max-old-space-size=1024'],
    // Subir o PGlite e aplicar as migrations leva alguns segundos.
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
