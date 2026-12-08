import type { IncomingMessage } from 'node:http';

import { AppError } from '@nantis/shared';
import type { ErrorCode } from '@nantis/shared';
import { BadRequestException, Catch, NotFoundException } from '@nestjs/common';
import type { ArgumentsHost, ExceptionFilter } from '@nestjs/common';
import type { HttpAdapterHost } from '@nestjs/core';

import { ownDataValue, pickIdFields, validOrOmit } from '../logging/fields.js';
import type { AppLogger, LogFields } from '../logging/logger.js';
import { getTraceContext, runWithTraceContext } from '../logging/trace-context.js';
import type { TraceContext } from '../logging/trace-context.js';
import { getRequestTraceContext, routePatternOf } from '../logging/trace.middleware.js';

// SECURITY: códigos que indicam possível tentativa de acesso indevido; saem no log com securityEvent: true.
const SECURITY_EVENT_CODES: ReadonlySet<ErrorCode> = new Set<ErrorCode>(['TENANT_MISMATCH']);

/**
 * Converte qualquer exceção em um `AppError` do catálogo.
 *
 * Regras: `AppError` passa como está; rota inexistente (404 do Nest) vira `NOT_FOUND`;
 * 400 do Nest (ex.: JSON malformado) vira `VALIDATION_FAILED`; todo o resto vira `INTERNAL_ERROR`.
 * Segurança: a exceção original não é copiada para a mensagem pública.
 *
 * @param exception o que foi lançado
 * @returns o erro de catálogo correspondente
 */
export function toAppError(exception: unknown): AppError {
  if (exception instanceof AppError) return exception;
  if (exception instanceof NotFoundException) return new AppError('NOT_FOUND');
  if (exception instanceof BadRequestException) return new AppError('VALIDATION_FAILED');
  return new AppError('INTERNAL_ERROR');
}

/**
 * Filtro global: toda exceção vira a resposta pública do catálogo de erros.
 *
 * Regras: responde `AppError.toPublic(traceId)` com o status HTTP do código. Erros 5xx são
 * registrados como `error` (nome do erro e frames da stack), os demais como `warn`.
 * Segurança: o log leva só método, padrão da rota (ou `unmatched`), código, status e as chaves
 * de ID_FIELDS válidas de `details`, lidas por descritor sem executar getters (o resto nem é lido);
 * nunca URL, query, corpo ou mensagem do erro. TENANT_MISMATCH responde igual a NOT_FOUND, mas o log
 * guarda o código real com `securityEvent: true`. `catch()` nunca lança: falha interna vira
 * INTERNAL_ERROR.
 * Idempotência: não tem efeito além de responder e registrar.
 *
 * @see docs/errors.md
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  constructor(
    private readonly httpAdapterHost: HttpAdapterHost,
    private readonly logger: AppLogger,
  ) {}

  /**
   * Responde e registra a exceção; nunca lança.
   *
   * Regras: responde `AppError.toPublic(traceId)` com o status do código (TENANT_MISMATCH responde
   * como NOT_FOUND). 5xx registra `error` com nome do erro e frames; o resto, `warn`. Se qualquer
   * passo falhar, cai no fallback: registra `http.filter.failed` dentro do contexto de correlação
   * da requisição (WeakMap ou AsyncLocalStorage; se ainda não lido, tenta de novo) e responde
   * INTERNAL_ERROR (500) com o mesmo traceId.
   * Segurança: o log leva só método, padrão da rota, código, status, `securityEvent` e as chaves de
   * ID válidas de `details`, lidas por descritor (sem executar getters). Nunca URL, query, corpo ou
   * mensagem do erro. Todo campo é validado antes, para o modo estrito do logger não lançar aqui.
   * Idempotência: só responde e registra; chamado duas vezes, gera duas linhas de log e tenta
   * responder de novo (o adaptador HTTP recusa a segunda resposta, e o fallback engole a falha).
   *
   * @param exception o que foi lançado (qualquer valor)
   * @param host contexto do Nest; só `http` recebe resposta
   * @returns nada; a resposta sai pelo adaptador HTTP
   * @throws nunca: toda falha interna vira o fallback INTERNAL_ERROR
   * @see docs/errors.md
   * @see docs/adr/0002-logging.md
   */
  catch(exception: unknown, host: ArgumentsHost): void {
    let context: TraceContext | undefined;
    try {
      context = this.contextOf(host);
      this.handle(exception, host, context);
    } catch (failure) {
      this.fallback(failure, host, context);
    }
  }

  private contextOf(host: ArgumentsHost): TraceContext {
    const request = host.getType() === 'http' ? host.switchToHttp().getRequest<IncomingMessage>() : undefined;
    // O contexto da requisição (WeakMap) vale mesmo quando o AsyncLocalStorage se perdeu (issue NAN-1).
    return (
      (request && getRequestTraceContext(request)) ??
      getTraceContext() ?? { traceId: crypto.randomUUID(), companyId: null, userId: null }
    );
  }

  // contextOf protegido: se até ler o contexto falhar, abre um contexto novo.
  private contextOrNew(host: ArgumentsHost): TraceContext {
    try {
      return this.contextOf(host);
    } catch {
      return { traceId: crypto.randomUUID(), companyId: null, userId: null };
    }
  }

  private handle(exception: unknown, host: ArgumentsHost, context: TraceContext): void {
    const appError = toAppError(exception);
    const isHttp = host.getType() === 'http';
    const request = isHttp ? host.switchToHttp().getRequest<IncomingMessage>() : undefined;

    // Todo campo é validado antes (sem disparar o modo estrito do logger).
    const fields: LogFields = {
      ...pickIdFields(safeDetails(appError)),
      code: validOrOmit('code', appError.code),
      status: validOrOmit('status', appError.http),
      method: validOrOmit('method', request?.method),
      route: request ? validOrOmit('route', routePatternOf(request)) : undefined,
      securityEvent: SECURITY_EVENT_CODES.has(appError.code) ? true : undefined,
    };
    runWithTraceContext(context, () => {
      if (appError.http >= 500) this.logger.error('http.request.failed', exception, fields);
      else this.logger.warn('http.request.failed', fields);
    });

    if (!isHttp) return;
    const response: unknown = host.switchToHttp().getResponse();
    this.httpAdapterHost.httpAdapter.reply(response, appError.toPublic(context.traceId), appError.http);
  }

  // Último recurso: cada passo isolado, para o filtro nunca lançar. Log e resposta usam o mesmo
  // contexto (o da requisição, se houver), para o `ref` da resposta achar a linha do log.
  private fallback(failure: unknown, host: ArgumentsHost, known: TraceContext | undefined): void {
    const fallbackError = new AppError('INTERNAL_ERROR');
    const context = known ?? this.contextOrNew(host);
    try {
      runWithTraceContext(context, () => {
        this.logger.error('http.filter.failed', failure, { code: 'INTERNAL_ERROR', status: 500 });
      });
    } catch {
      // Sem log possível: segue para tentar responder.
    }
    try {
      if (host.getType() !== 'http') return;
      const response: unknown = host.switchToHttp().getResponse();
      this.httpAdapterHost.httpAdapter.reply(response, fallbackError.toPublic(context.traceId), fallbackError.http);
    } catch {
      // Resposta já enviada ou conexão perdida: nada mais a fazer sem lançar.
    }
  }
}

/** `details` do AppError lido por descritor (sem getter); `undefined` se a leitura falhar. */
function safeDetails(appError: AppError): unknown {
  try {
    return ownDataValue(appError, 'details');
  } catch {
    return undefined;
  }
}
