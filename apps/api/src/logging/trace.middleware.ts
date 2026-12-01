import type { IncomingMessage, ServerResponse } from 'node:http';
import { AsyncLocalStorage } from 'node:async_hooks';

import { resolveTraceId } from '@nantis/shared';
import type { Logger } from 'pino';

import { runWithTraceContext } from './trace-context.js';
import type { TraceContext } from './trace-context.js';

export const TRACE_HEADER = 'x-trace-id';

// Guarda o contexto também por requisição: parsers de corpo podem perder o AsyncLocalStorage,
// e o filtro de exceções precisa do traceId mesmo nesses casos.
const contextByRequest = new WeakMap<IncomingMessage, TraceContext>();

/**
 * Lê o contexto de correlação associado a uma requisição HTTP.
 *
 * @param request a requisição recebida
 * @returns o contexto, ou `undefined` se o middleware não rodou para ela
 */
export function getRequestTraceContext(request: IncomingMessage): TraceContext | undefined {
  return contextByRequest.get(request);
}

/**
 * Cria o middleware que abre o contexto de correlação de cada requisição e registra o acesso.
 *
 * Regras: usa o `x-trace-id` recebido se válido, senão gera um; devolve o traceId no mesmo
 * cabeçalho da resposta; ao terminar, registra método, caminho, status e duração.
 * Segurança: o cabeçalho é validado com Zod (`resolveTraceId`); a query string não vai para o
 * log, porque pode conter dados pessoais; corpo e cabeçalhos também não são registrados.
 * Idempotência: sem efeitos além do log; repetir a requisição gera outra linha de log.
 *
 * @param logger logger da API
 * @returns middleware no formato Express/Node (req, res, next)
 */
export function createTraceMiddleware(logger: Logger) {
  return (request: IncomingMessage, response: ServerResponse, next: () => void): void => {
    const context: TraceContext = { traceId: resolveTraceId(request.headers[TRACE_HEADER]), companyId: null };
    contextByRequest.set(request, context);
    response.setHeader(TRACE_HEADER, context.traceId);

    const startedAt = performance.now();
    // TODO(NAN-1): rotas POST/PUT podem perder o contexto do traceId. O parser de corpo do Express
    // lê o stream em callbacks de evento, fora do AsyncLocalStorage aberto aqui, e os logs dentro do
    // handler sairiam com traceId null. O filtro de exceções já usa o WeakMap acima como reserva.
    // Etapa 3: criar a primeira rota POST com um teste que exige o traceId no log do handler e, se
    // falhar, abrir o contexto depois do parser (ou reabri-lo num interceptor do Nest).
    runWithTraceContext(context, () => {
      response.on(
        'finish',
        AsyncLocalStorage.bind(() => {
          logger.info(
            {
              method: request.method,
              path: (request.url ?? '').split('?')[0],
              status: response.statusCode,
              durationMs: Math.round(performance.now() - startedAt),
            },
            'requisição concluída',
          );
        }),
      );
      next();
    });
  };
}
