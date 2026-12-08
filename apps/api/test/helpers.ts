import { createLogger } from '../src/logging/logger.js';
import { createPinoLogger } from '../src/logging/pino.js';
import type { DestinationStream } from '../src/logging/pino.js';

/**
 * Logger que escreve em memória, para os testes lerem cada linha JSON.
 * `pino` é a camada base (última barreira); `logger` é o AppLogger usado pela aplicação.
 * `strict`: true lança erro em campo descartado (padrão em NODE_ENV=test); false descarta em silêncio,
 * como em produção.
 */
export function createMemoryLogger(options: { strict?: boolean } = {}) {
  const lines: string[] = [];
  const destination: DestinationStream = { write: (chunk: string) => void lines.push(chunk) };
  const pino = createPinoLogger({ level: 'trace', destination });
  const logger = createLogger({ level: 'trace', base: pino, ...options });
  const records = (): Record<string, unknown>[] => lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  return { pino, logger, lines, records };
}

/** IDs de exemplo com formato válido para o AppLogger (UUID e hexadecimal). */
export const CONTACT_ID = '550e8400-e29b-41d4-a716-446655440000';
export const CONVERSATION_ID = '9f86d081884c7d65';
export const SLOT_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
