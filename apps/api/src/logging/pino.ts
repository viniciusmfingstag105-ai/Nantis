import { pino } from 'pino';
import type { DestinationStream, LevelWithSilent, Logger } from 'pino';

import { maskText, maskValue } from './mask.js';
import { getTraceContext } from './trace-context.js';

export type { DestinationStream, LevelWithSilent } from 'pino';

/** Campos que vêm só do contexto (AsyncLocalStorage), já validados; não passam pelo mascaramento. */
export const CONTEXT_KEYS = ['traceId', 'companyId', 'userId'] as const;

export interface CreatePinoLoggerOptions {
  level: LevelWithSilent;
  /** Para testes: onde escrever. Padrão: stdout. */
  destination?: DestinationStream;
}

/**
 * Cria a instância pino base da API. Código de aplicação usa o `AppLogger` (logger.ts), nunca esta.
 *
 * Regras: toda linha sai em JSON com `traceId`, `companyId` e `userId` do contexto, que vencem
 * qualquer valor vindo do payload ou de bindings de logger filho.
 * Segurança: última camada de proteção. O mascaramento roda na linha já serializada
 * (`hooks.streamWrite`), então interpolação `%j`, `Error` como argumento e bindings de `child()`
 * também passam por ele. Os campos de contexto ficam de fora para a correlação não quebrar.
 *
 * @param options nível mínimo e destino opcional
 * @returns a instância pino
 */
export function createPinoLogger(options: CreatePinoLoggerOptions): Logger {
  return pino(
    {
      level: options.level,
      base: { service: 'nantis-api' },
      timestamp: pino.stdTimeFunctions.isoTime,
      mixin: () => {
        const context = getTraceContext();
        return {
          traceId: context?.traceId ?? null,
          companyId: context?.companyId ?? null,
          userId: context?.userId ?? null,
        };
      },
      // O padrão do pino deixa o payload vencer a mixin; aqui o contexto autenticado vence.
      mixinMergeStrategy: (mergeObject, mixinObject) => ({ ...mergeObject, ...mixinObject }),
      formatters: { level: (label) => ({ level: label }) },
      hooks: { streamWrite: maskLogLine },
    },
    options.destination,
  );
}

/**
 * Mascara uma linha de log já serializada, preservando os campos de contexto.
 *
 * Regras: bindings de `child()` podem repetir chaves do contexto; o `JSON.parse` fica com a última
 * ocorrência, que é sempre a da mixin (contexto).
 * Segurança: linha que não é JSON válido é mascarada como texto puro.
 * Idempotência: aplicar duas vezes dá o mesmo resultado.
 *
 * @param line linha JSON produzida pelo pino
 * @returns a linha mascarada, terminada em quebra de linha
 */
export function maskLogLine(line: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return maskText(line);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return maskText(line);

  const record = parsed as Record<string, unknown>;
  const masked = maskValue(record) as Record<string, unknown>;
  for (const key of CONTEXT_KEYS) {
    if (key in record) masked[key] = record[key];
  }
  return `${JSON.stringify(masked)}\n`;
}
