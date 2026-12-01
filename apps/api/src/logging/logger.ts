import type { LoggerService } from '@nestjs/common';
import { pino } from 'pino';
import type { DestinationStream, Level, LevelWithSilent, Logger } from 'pino';

import { maskText, maskValue } from './mask.js';
import { getTraceContext } from './trace-context.js';

export interface CreateLoggerOptions {
  level: LevelWithSilent;
  /** Para testes: onde escrever. Padrão: stdout. */
  destination?: DestinationStream;
}

/**
 * Cria o logger JSON (pino) da API.
 *
 * Regras: toda linha sai em JSON com `traceId` e `companyId` do contexto da requisição
 * (`null` fora de requisição), nível como texto e data ISO em UTC.
 * Segurança: mensagens e objetos passam por `maskText`/`maskValue` antes de serem escritos
 * (telefone, e-mail, CPF e tokens).
 *
 * @param options nível mínimo e destino opcional
 * @returns a instância pino
 * @see apps/api/src/logging/mask.ts
 */
export function createLogger(options: CreateLoggerOptions): Logger {
  return pino(
    {
      level: options.level,
      base: { service: 'nantis-api' },
      timestamp: pino.stdTimeFunctions.isoTime,
      // A mixin roda por linha, então o traceId acompanha a requisição sem passar o logger adiante.
      mixin: () => {
        const context = getTraceContext();
        return { traceId: context?.traceId ?? null, companyId: context?.companyId ?? null };
      },
      formatters: {
        level: (label) => ({ level: label }),
        log: (object) => maskValue(object) as Record<string, unknown>,
      },
      hooks: {
        logMethod(args, method) {
          const masked = args.map((arg: unknown) => (typeof arg === 'string' ? maskText(arg) : arg));
          method.apply(this, masked as typeof args);
        },
      },
    },
    options.destination,
  );
}

/**
 * Adapta o pino para o `LoggerService` do Nest, para os logs internos do framework também
 * saírem em JSON, com traceId e mascarados.
 */
export class NestPinoLogger implements LoggerService {
  constructor(private readonly logger: Logger) {}

  log(message: unknown, ...params: unknown[]): void {
    this.write('info', message, params);
  }

  error(message: unknown, ...params: unknown[]): void {
    this.write('error', message, params);
  }

  warn(message: unknown, ...params: unknown[]): void {
    this.write('warn', message, params);
  }

  debug(message: unknown, ...params: unknown[]): void {
    this.write('debug', message, params);
  }

  verbose(message: unknown, ...params: unknown[]): void {
    this.write('trace', message, params);
  }

  fatal(message: unknown, ...params: unknown[]): void {
    this.write('fatal', message, params);
  }

  private write(level: Level, message: unknown, params: unknown[]): void {
    // O Nest passa o "contexto" (nome da classe) como último parâmetro de texto.
    const last = params.at(-1);
    const context = typeof last === 'string' ? last : undefined;
    if (message instanceof Error) {
      this.logger[level]({ context, err: message }, message.message);
    } else if (typeof message === 'object' && message !== null) {
      this.logger[level]({ context, ...message });
    } else {
      this.logger[level]({ context }, String(message));
    }
  }
}
