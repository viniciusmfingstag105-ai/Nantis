import { existsSync } from 'node:fs';
import { isAbsolute, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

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
// Raiz do monorepo: este arquivo fica em apps/api/{src,dist}/logging/, nos dois casos 4 níveis abaixo.
const PROJECT_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
// Local do frame: o último "(...)" da linha (o V8 o escreve depois do nome da função) ou, sem nome,
// tudo depois de "at ". O nome da função nunca é lido.
const FRAME_WITH_NAME = /\(([^()]+)\)$/;
const FRAME_WITHOUT_NAME = /^at ([^\s()]+)$/;
const LOCATION = /^(.+):(\d{1,7}):(\d{1,7})$/;
const RELATIVE_PATH = /^[A-Za-z0-9_.@+-]{1,120}(?:\/[A-Za-z0-9_.@+-]{1,120}){0,40}$/;
const ABSOLUTE_PATH = /^(?:\/|[A-Za-z]:[\\/])/;
// Teto de frames por erro: suficiente para diagnóstico, sem linhas enormes no log.
const MAX_FRAMES = 15;
// Teto de linhas da stack examinadas: limita o trabalho (e as idas ao disco) com stacks enormes.
const MAX_EXAMINED_LINES = 50;
// Cache de "o arquivo existe?" por caminho absoluto, para não ir ao disco a cada erro.
const MAX_CACHED_PATHS = 500;
const fileExistsCache = new Map<string, boolean>();

/**
 * Descreve um erro sem a mensagem e sem nada que o chamador controle livremente.
 *
 * Regras:
 * - `errName` só se `name` for texto no formato `XxxError`/`XxxException`; senão, `Error`.
 * - Stack: remove o prefixo exato `${name}: ${message}` (ou só `${name}` com mensagem vazia) do
 *   início de `err.stack`; se a stack não começar com ele, não registra stack nenhuma. Depois, cada
 *   frame vira só `caminho:linha:coluna`, com caminho relativo à raiz do projeto. Todo frame
 *   registrado corresponde a um arquivo existente no disco: frames `node:`, sem local de arquivo,
 *   fora da raiz, de arquivo inexistente ou com caractere fora do formato são omitidos. No máximo
 *   50 linhas examinadas e 15 frames registrados.
 * - `code` só para AppError, validado contra o catálogo.
 * Segurança: nunca serializa `err.name`, `err.cause`, propriedades do erro nem o nome da função
 * dos frames (pode vir de dado externo, ex.: chave computada); getters que lançam resultam em
 * `{ errName: 'Error' }`. O caminho relativo também não expõe o diretório da máquina. Só entra
 * caminho de arquivo que existe: um caminho inventado pode carregar conteúdo privado no nome.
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
  // PERF: o custo é limitado pela entrada, não pela saída: no máximo MAX_EXAMINED_LINES linhas
  // passam pela normalização (cada uma pode ir ao disco), e o laço para com MAX_FRAMES válidos.
  const lines = stack
    .slice(header.length)
    .split('\n', MAX_EXAMINED_LINES + 1)
    .slice(1);
  const frames: string[] = [];
  for (const line of lines) {
    const frame = normalizeFrame(line.trim());
    if (frame !== undefined) frames.push(frame);
    if (frames.length >= MAX_FRAMES) break;
  }
  return frames;
}

/** Converte uma linha `at ...` do V8 em `caminho/relativo:linha:coluna`, sem o nome da função. */
function normalizeFrame(line: string): string | undefined {
  if (!line.startsWith('at ')) return undefined;
  const location = (FRAME_WITH_NAME.exec(line) ?? FRAME_WITHOUT_NAME.exec(line))?.[1];
  const parts = location === undefined ? null : LOCATION.exec(location);
  if (!parts) return undefined;
  const [, file = '', lineNumber, column] = parts;
  // Frames `node:` são sempre omitidos: não há arquivo no disco para provar que são reais.
  const path = relativeToRoot(file);
  return path === undefined ? undefined : `${path}:${lineNumber}:${column}`;
}

/** Caminho relativo à raiz do projeto, com `/`; `undefined` se não for arquivo dentro da raiz. */
function relativeToRoot(file: string): string | undefined {
  let absolute: string;
  try {
    absolute = file.startsWith('file://') ? fileURLToPath(file) : file;
  } catch {
    return undefined;
  }
  if (!ABSOLUTE_PATH.test(absolute)) return undefined;
  const path = relative(PROJECT_ROOT, absolute).replaceAll('\\', '/');
  if (path.startsWith('..') || isAbsolute(path) || !RELATIVE_PATH.test(path)) return undefined;
  return fileExists(absolute) ? path : undefined;
}

// SECURITY: só caminho de arquivo real vai para o log; `err.stack` pode ser reescrita com um caminho
// inventado que carrega dado privado no nome do arquivo.
function fileExists(absolute: string): boolean {
  const cached = fileExistsCache.get(absolute);
  if (cached !== undefined) return cached;
  let exists: boolean;
  try {
    exists = existsSync(absolute);
  } catch {
    exists = false;
  }
  // Cache limitado: quando cheio, sai a entrada mais antiga (o Map guarda a ordem de inserção).
  if (fileExistsCache.size >= MAX_CACHED_PATHS) {
    const oldest = fileExistsCache.keys().next().value;
    if (oldest !== undefined) fileExistsCache.delete(oldest);
  }
  fileExistsCache.set(absolute, exists);
  return exists;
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
