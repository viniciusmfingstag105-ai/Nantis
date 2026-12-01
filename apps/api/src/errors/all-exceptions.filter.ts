import type { IncomingMessage } from 'node:http';

import { AppError } from '@nantis/shared';
import type { ErrorCode } from '@nantis/shared';
import { BadRequestException, Catch, NotFoundException } from '@nestjs/common';
import type { ArgumentsHost, ExceptionFilter } from '@nestjs/common';
import type { HttpAdapterHost } from '@nestjs/core';
import type { Logger } from 'pino';

import { getTraceContext } from '../logging/trace-context.js';
import { getRequestTraceContext } from '../logging/trace.middleware.js';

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
 * Regras: responde `AppError.toPublic(traceId)` com o status HTTP do código; erros 5xx são
 * registrados como `error`, os demais como `warn`.
 * Segurança: stack, mensagem original e `details` vão só para o log (mascarados), nunca para a resposta.
 * TENANT_MISMATCH responde igual a NOT_FOUND, mas o log guarda o código real com `securityEvent: true`.
 * Idempotência: não tem efeito além de responder e registrar.
 *
 * @see docs/errors.md
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  constructor(
    private readonly httpAdapterHost: HttpAdapterHost,
    private readonly logger: Logger,
  ) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const appError = toAppError(exception);
    const isHttp = host.getType() === 'http';
    const request = isHttp ? host.switchToHttp().getRequest<IncomingMessage>() : undefined;
    const traceId =
      (request && getRequestTraceContext(request)?.traceId) ?? getTraceContext()?.traceId ?? crypto.randomUUID();

    const logPayload = {
      traceId,
      code: appError.code,
      http: appError.http,
      details: appError.details,
      ...(SECURITY_EVENT_CODES.has(appError.code) ? { securityEvent: true } : {}),
      err: exception instanceof Error ? exception : { value: exception },
    };
    if (appError.http >= 500) this.logger.error(logPayload, 'erro não tratado');
    else this.logger.warn(logPayload, 'erro de aplicação');

    if (!isHttp) return;
    const response: unknown = host.switchToHttp().getResponse();
    this.httpAdapterHost.httpAdapter.reply(response, appError.toPublic(traceId), appError.http);
  }
}
