import type { IncomingMessage } from 'node:http';

import { AppError } from '@nantis/shared';
import type { ErrorCode } from '@nantis/shared';
import { BadRequestException, Catch, NotFoundException } from '@nestjs/common';
import type { ArgumentsHost, ExceptionFilter } from '@nestjs/common';
import type { HttpAdapterHost } from '@nestjs/core';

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
 * Segurança: o log leva só método, padrão da rota (ou `unmatched`), código, status e os campos
 * permitidos de `details`; nunca URL, query, corpo ou mensagem do erro. TENANT_MISMATCH responde
 * igual a NOT_FOUND, mas o log guarda o código real com `securityEvent: true`.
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

  catch(exception: unknown, host: ArgumentsHost): void {
    const appError = toAppError(exception);
    const isHttp = host.getType() === 'http';
    const request = isHttp ? host.switchToHttp().getRequest<IncomingMessage>() : undefined;
    // O contexto da requisição (WeakMap) vale mesmo quando o AsyncLocalStorage se perdeu (issue NAN-1).
    const context: TraceContext = (request && getRequestTraceContext(request)) ??
      getTraceContext() ?? { traceId: crypto.randomUUID(), companyId: null, userId: null };

    const fields: LogFields = {
      // details é Record<string, unknown>; o AppLogger descarta em tempo de execução o que não for permitido.
      ...(appError.details as LogFields | undefined),
      code: appError.code,
      status: appError.http,
      method: request?.method ?? null,
      route: request ? routePatternOf(request) : null,
      ...(SECURITY_EVENT_CODES.has(appError.code) ? { securityEvent: true } : {}),
    };
    runWithTraceContext(context, () => {
      if (appError.http >= 500) this.logger.error('http.request.failed', exception, fields);
      else this.logger.warn('http.request.failed', fields);
    });

    if (!isHttp) return;
    const response: unknown = host.switchToHttp().getResponse();
    this.httpAdapterHost.httpAdapter.reply(response, appError.toPublic(context.traceId), appError.http);
  }
}
