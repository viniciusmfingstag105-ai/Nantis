import { existsSync } from 'node:fs';
import type * as fs from 'node:fs';
import { fileURLToPath } from 'node:url';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createMemoryLogger } from './helpers.js';

// Espiona a verificação de existência de arquivo usada pelo logger, sem mudar o comportamento.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  return { ...actual, existsSync: vi.fn(actual.existsSync) };
});

const existsSpy = vi.mocked(existsSync);
const THIS_FILE = fileURLToPath(import.meta.url);
const SRC_DIR = fileURLToPath(new URL('../src/', import.meta.url));

/** Erro com stack forjada: um frame por arquivo dado. */
function errorWithFrames(files: string[]): Error {
  const error = new Error('safe');
  error.stack = ['Error: safe', ...files.map((file, index) => `    at handler (${file}:${index + 1}:2)`)].join('\n');
  return error;
}

/** Caminhos únicos (sem cache) de arquivos que não existem, dentro da raiz do projeto. */
function missingFiles(count: number): string[] {
  const run = crypto.randomUUID().replaceAll('-', '');
  return Array.from({ length: count }, (_, index) => `${SRC_DIR}ausente-${run}-${index}.ts`);
}

describe.each([
  { mode: 'produção (descarta)', strict: false },
  { mode: 'estrito (lança)', strict: true },
])('custo da normalização da stack — modo $mode', ({ strict }) => {
  beforeEach(() => {
    existsSpy.mockClear();
  });

  it('stack com 2000 caminhos inexistentes: no máximo 50 linhas examinadas', () => {
    const { logger, records } = createMemoryLogger({ strict });
    logger.error('http.request.failed', errorWithFrames(missingFiles(2000)));

    expect(existsSpy.mock.calls.length).toBeGreaterThan(0);
    expect(existsSpy.mock.calls.length).toBeLessThanOrEqual(50);
    expect(records()[0]).not.toHaveProperty('stack');
  });

  it('para de examinar assim que tem 15 frames válidos', () => {
    const { logger, records } = createMemoryLogger({ strict });
    const missing = missingFiles(30);
    logger.error('http.request.failed', errorWithFrames([...Array.from({ length: 15 }, () => THIS_FILE), ...missing]));

    expect(records()[0]?.stack).toHaveLength(15);
    const checked = new Set(existsSpy.mock.calls.map(([path]) => String(path)));
    for (const file of missing) expect(checked.has(file)).toBe(false);
  });
});
