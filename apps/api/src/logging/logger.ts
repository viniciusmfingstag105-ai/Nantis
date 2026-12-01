import { AppError } from '@nantis/shared';
import type { LoggerService } from '@nestjs/common';
import type { Logger } from 'pino';

import { toKnownEvent } from './events.js';
import type { LogEvent } from './events.js';
import { CONTEXT_KEYS, createPinoLogger } from './pino.js';
import type { CreatePinoLoggerOptions } from './pino.js';

export type { LogEvent } from './events.js';

/** Valores aceitos num campo de log: só primitivos. Objetos e arrays são descartados. */
export type LogValue = string | number | boolean | null;

/** Campos permitidos além de IDs. Nada de texto livre: mensagens, nomes e conteúdo ficam de fora. */
const ALLOWED_FIELDS = [
  'code',
  'status',
  'method',
  'route',
  'durationMs',
  'count',
  'attempt',
  'port',
  'securityEvent',
  'context',
] as const;

type AllowedField = (typeof ALLOWED_FIELDS)[number];

/**
 * Campos de um log: a lista permitida mais chaves terminadas em `Id` (contactId, conversationId...), cujo
 * valor precisa ser UUID ou hex de 16 a 64 com ao menos uma letra; números e textos só com dígitos são descartados.
 * traceId, companyId e userId são aceitos pelo tipo, mas sempre substituídos pelos do contexto.
 */
export type LogFields = { readonly [K in AllowedField]?: LogValue } & { readonly [K: `${string}Id`]: LogValue };

const ALLOWED: ReadonlySet<string> = new Set(ALLOWED_FIELDS);
const ID_KEY = /^[a-z][A-Za-z0-9]*Id$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Exige ao menos uma letra a-f: sequências só de dígitos podem ser telefone, CPF ou outro dado pessoal.
const HEX_ID = /^(?=[0-9a-f]*[a-f])[0-9a-f]{16,64}$/i;
const CONTEXT: ReadonlySet<string> = new Set(CONTEXT_KEYS);
const MAX_VALUE_LENGTH = 200;

/** Logger da aplicação: eventos fixos e campos permitidos. É a única API de log fora de src/logging. */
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
}

/**
 * Cria o logger da aplicação sobre o pino base.
 *
 * Regras: `event` é um nome do catálogo (events.ts); `fields` só aceita chaves permitidas e valores
 * primitivos; o resto é descartado e só o nome da chave vai para `droppedFields`. Sem interpolação.
 * Segurança: traceId, companyId e userId vêm sempre do contexto e vencem `fields`. Erros registram
 * só `errName`, `code` (se AppError) e os frames da stack, nunca a mensagem. O mascaramento do pino
 * base continua como última camada.
 *
 * @param options nível mínimo, destino opcional ou instância base
 * @returns o AppLogger
 * @see AGENTS.md (regras 9 e 11)
 */
export function createLogger(options: CreateLoggerOptions): AppLogger {
  return wrap(options.base ?? createPinoLogger(options));
}

function wrap(base: Logger): AppLogger {
  const write = (level: 'debug' | 'info' | 'warn' | 'error' | 'fatal', event: string, extra: object): void => {
    base[level]({ event: toKnownEvent(event), ...extra });
  };
  return {
    debug: (event, fields) => {
      write('debug', event, sanitizeFields(fields));
    },
    info: (event, fields) => {
      write('info', event, sanitizeFields(fields));
    },
    warn: (event, fields) => {
      write('warn', event, sanitizeFields(fields));
    },
    error: (event, err, fields) => {
      write('error', event, { ...sanitizeFields(fields), ...describeError(err) });
    },
    fatal: (event, err, fields) => {
      write('fatal', event, { ...sanitizeFields(fields), ...describeError(err) });
    },
    child: (bindings) => {
      // Bindings com chave proibida são descartadas aqui; o nome delas não vai para o filho.
      const allowed = sanitizeFields(bindings);
      delete allowed.droppedFields;
      return wrap(base.child(allowed));
    },
  };
}

/**
 * Filtra os campos de um log pela lista permitida.
 *
 * Regras: aceita chaves de ALLOWED_FIELDS com valor primitivo (textos cortados em 200 caracteres) e
 * chaves terminadas em `Id` só com valor de formato de ID (`isIdValue`). Chaves de contexto, fora da
 * lista ou com valor fora do formato são descartadas e listadas (só o nome) em `droppedFields`.
 *
 * @param fields campos recebidos (podem vir de código não tipado)
 * @returns os campos aceitos, mais `droppedFields` quando algo foi descartado
 */
export function sanitizeFields(fields: Readonly<Record<string, unknown>> | undefined): Record<string, unknown> {
  if (fields === undefined) return {};
  const out: Record<string, unknown> = {};
  const dropped: string[] = [];
  for (const [key, value] of Object.entries(fields)) {
    const accepted = !CONTEXT.has(key) && (ALLOWED.has(key) ? isLogValue(value) : ID_KEY.test(key) && isIdValue(value));
    if (!accepted) {
      dropped.push(key);
      continue;
    }
    out[key] = typeof value === 'string' ? value.slice(0, MAX_VALUE_LENGTH) : value;
  }
  if (dropped.length > 0) out.droppedFields = dropped;
  return out;
}

function isLogValue(value: unknown): value is LogValue {
  return value === null || ['string', 'number', 'boolean'].includes(typeof value);
}

/**
 * Confere se o valor de uma chave `...Id` tem formato de ID.
 *
 * Segurança: impede que uma chave com nome de ID carregue texto livre (ex.: `contactId: 'Maria Silva'`).
 *
 * @param value valor recebido
 * @returns true só para UUID ou hexadecimal de 16 a 64 caracteres com ao menos uma letra a-f
 */
export function isIdValue(value: unknown): boolean {
  // Números nunca: um telefone salvo como número passaria sem máscara (o mascaramento só olha texto).
  return typeof value === 'string' && (UUID.test(value) || HEX_ID.test(value));
}

/**
 * Descreve um erro sem a mensagem.
 *
 * Segurança: a mensagem de um erro pode conter URL, query, nomes ou conteúdo de conversa; por isso
 * só saem o nome, o código do catálogo e as linhas `at ...` da stack (a primeira linha, com a
 * mensagem, é descartada).
 *
 * @param err o que foi lançado
 * @returns `{ errName, code?, stack? }`
 */
export function describeError(err: unknown): Record<string, unknown> {
  if (!(err instanceof Error)) return { errName: typeof err };
  const frames = (err.stack ?? '')
    .split('\n')
    .filter((line) => /^\s+at\s/.test(line))
    .map((line) => line.trim());
  return {
    errName: err.name,
    ...(err instanceof AppError ? { code: err.code } : {}),
    ...(frames.length > 0 ? { stack: frames } : {}),
  };
}

/**
 * Adapta o AppLogger para o `LoggerService` do Nest.
 *
 * Segurança: o texto das mensagens do Nest não é registrado (pode carregar mensagens de erro);
 * sai só o evento `nest.<nível>` e o contexto (nome da classe). Erros passam por `describeError`.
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

// O Nest passa o "contexto" (nome da classe) como último parâmetro de texto.
function contextOf(params: unknown[]): LogFields {
  const last = params.at(-1);
  return typeof last === 'string' ? { context: last } : {};
}
