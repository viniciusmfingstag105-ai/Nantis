import type { DestinationStream } from 'pino';

import { createLogger } from '../src/logging/logger.js';

/** Logger que escreve em memória, para os testes lerem cada linha JSON. */
export function createMemoryLogger() {
  const lines: string[] = [];
  const destination: DestinationStream = { write: (chunk: string) => void lines.push(chunk) };
  const logger = createLogger({ level: 'trace', destination });
  const records = (): Record<string, unknown>[] => lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  return { logger, lines, records };
}
