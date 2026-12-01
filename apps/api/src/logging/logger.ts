import { AppError } from '@nantis/shared';
import type { LoggerService } from '@nestjs/common';
import type { Logger } from 'pino';

import { toKnownEvent } from './events.js';
import type { LogEvent } from './events.js';
import { validOrOmit, validateFields } from './fields.js';
import type { LogFields } from './fields.js';
import { createPinoLogger } from './pino.js';
import type { CreatePinoLoggerOptions } from './pino.js';

export type { LogEvent } from './events.js';
export type { LogFields } from './fields.js';

/** Logger da aplicação: eventos fixos e campos do registro. É a única API de log fora de src/logging. */
export interface AppLogger {
  debug(event: LogEvent, fields?: LogFields): void;
  info(event: LogEvent, fields?: LogFields): void;
  warn(event: LogEvent, fields?: LogFields): void;
  error(event: LogEvent, err: unknown, fields?: LogFields): void;
  fatal(event: LogEvent, err: unknown, fields?: LogFields): void;
  child(bindings: LogFields): AppLogger;
}

export interface CreateLoggerOptions extends CreatePinoLoggerOptions {
  /** Para testes: reaproveitar uma instância pino já criada. */
  base?: Logger;
  /**
   * true: campo descartado lança `LogFieldError`, para o dev perceber na hora.
   * Padrão: true só com NODE_ENV=test ou development; sem NODE_ENV (ou em produção), descarta em silêncio.
   */
  strict?: boolean;
}

/** Lançado no modo estrito quando um campo é descartado. Não carrega nome nem valor do campo. */
export class LogFieldError extends Error {
  constructor(event: LogEvent, droppedCount: number) {
    super(`AppLogger: ${droppedCount} campo(s) fora do registro no evento '${event}'. Veja src/logging/fields.ts.`);
    this.name = 'LogFieldError';
  }
}

/**
 * Cria o logger da aplicação sobre o pino base.
 *
 * Regras: `event` é um nome do catálogo (events.ts); cada campo passa pelo validador do registro
 * (fields.ts). Campo descartado vira só `droppedCount` no modo produção e lança `LogFieldError` no
 * modo estrito. Sem interpolação.
 * Segurança: traceId, companyId e userId vêm sempre do contexto. Erros registram só `errName`
 * validado, `code` (se AppError) e frames reais da stack, nunca a mensagem, o `name` livre, a
 * `cause` nem propriedades do erro. O mascaramento do pino base continua como última camada.
 *
 * @param options nível mínimo, destino opcional, instância base e modo estrito
 * @returns o AppLogger
 * @throws LogFieldError no modo estrito, quando algum campo é descartado
 * @see docs/adr/0002-logging.md
 */
export function createLogger(options: CreateLoggerOptions): AppLogger {
  const strict = options.strict ?? ['test', 'development'].includes(process.env.NODE_ENV ?? '');
  return wrap(options.base ?? createPinoLogger(options), strict);
}

type Level = 'debug' | 'info' | 'warn' | 'error' | 'fatal';

function wrap(base: Logger, strict: boolean): AppLogger {
  const validated = (event: LogEvent, fields: LogFields | undefined): Record<string, unknown> => {
    const { accepted, droppedCount } = validateFields(fields);
    if (droppedCount === 0) return accepted;
    if (strict) throw new LogFieldError(event, droppedCount);
    return { ...accepted, droppedCount };
  };
  const write = (level: Level, rawEvent: string, fields: LogFields | undefined, err?: { value: unknown }): void => {
    const event = toKnownEvent(rawEvent);
    const payload = validated(event, fields);
    base[level]({ ...payload, ...(err ? describeError(err.value) : {}), event });
  };
  return {
    debug: (event, fields) => {
      write('debug', event, fields);
    },
    info: (event, fields) => {
      write('info', event, fields);
    },
    warn: (event, fields) => {
      write('warn', event, fields);
    },
    error: (event, err, fields) => {
      write('error', event, fields, { value: err });
    },
    fatal: (event, err, fields) => {
      write('fatal', event, fields, { value: err });
    },
    child: (bindings) => {
      const { accepted, droppedCount } = validateFields(bindings);
      if (droppedCount > 0 && strict) throw new LogFieldError('log.unknown_event', droppedCount);
      return wrap(base.child(accepted), strict);
    },
  };
}

const ERROR_NAME = /^[A-Z][A-Za-z]{0,40}(Error|Exception)$/;
// Frame real do V8: "at [função ](caminho:linha:coluna)" com caminho file://, node:, / ou C:\.
const STACK_FRAME = /^at (?:[^()]* \()?(?:file:\/\/|node:|\/|[A-Za-z]:\\)[^()]*:\d+:\d+\)?$/;

/**
 * Descreve um erro sem a mensagem e sem nada que o chamador controle livremente.
 *
 * Regras:
 * - `errName` só se `name` for texto no formato `XxxError`/`XxxException`; senão, `Error`.
 * - Stack: remove o prefixo exato `${name}: ${message}` (ou só `${name}` com mensagem vazia) do
 *   início de `err.stack`; se a stack não começar com ele, não registra stack nenhuma. Depois, mantém
 *   só as linhas que são frames reais (`at` + caminho de arquivo + `:linha:coluna`).
 * - `code` só para AppError, validado contra o catálogo.
 * Segurança: nunca serializa `err.name`, `err.cause` nem propriedades do erro; getters que lançam
 * resultam em `{ errName: 'Error' }`.
 *
 * @param err o que foi lançado
 * @returns `{ errName, code?, stack? }`
 */
export function describeError(err: unknown): { errName: string; code?: string; stack?: string[] } {
  if (!(err instanceof Error)) return { errName: 'Error' };
  try {
    const name: unknown = err.name;
    const message: unknown = err.message;
    const stack: unknown = err.stack;
    const code = err instanceof AppError ? validOrOmit('code', err.code) : undefined;
    const frames = stackFrames(name, message, stack);
    return {
      errName: typeof name === 'string' && ERROR_NAME.test(name) ? name : 'Error',
      ...(code === undefined ? {} : { code }),
      ...(frames.length > 0 ? { stack: frames } : {}),
    };
  } catch {
    return { errName: 'Error' };
  }
}

function stackFrames(name: unknown, message: unknown, stack: unknown): string[] {
  if (typeof stack !== 'string' || typeof message !== 'string') return [];
  const header = message === '' ? String(name) : `${String(name)}: ${message}`;
  if (!stack.startsWith(header)) return [];
  return stack
    .slice(header.length)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => STACK_FRAME.test(line));
}

/**
 * Adapta o AppLogger para o `LoggerService` do Nest.
 *
 * Segurança: o texto das mensagens do Nest não é registrado (pode carregar mensagens de erro);
 * sai só o evento `nest.<nível>` e o contexto, se for um nome conhecido (fields.ts). Erros passam
 * por `describeError`.
 */
export class NestLoggerAdapter implements LoggerService {
  constructor(private readonly logger: AppLogger) {}

  log(_message: unknown, ...params: unknown[]): void {
    this.logger.info('nest.log', contextOf(params));
  }

  warn(_message: unknown, ...params: unknown[]): void {
    this.logger.warn('nest.warn', contextOf(params));
  }

  debug(_message: unknown, ...params: unknown[]): void {
    this.logger.debug('nest.debug', contextOf(params));
  }

  verbose(_message: unknown, ...params: unknown[]): void {
    this.logger.debug('nest.verbose', contextOf(params));
  }

  error(message: unknown, ...params: unknown[]): void {
    this.logger.error('nest.error', message, contextOf(params));
  }

  fatal(message: unknown, ...params: unknown[]): void {
    this.logger.fatal('nest.fatal', message, contextOf(params));
  }
}

// O Nest passa o "contexto" (nome da classe) como último parâmetro; nome desconhecido é omitido.
function contextOf(params: unknown[]): LogFields {
  return { context: validOrOmit('context', params.at(-1)) };
}
