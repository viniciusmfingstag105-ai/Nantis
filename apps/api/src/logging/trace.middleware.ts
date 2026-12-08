import type { IncomingMessage, ServerResponse } from 'node:http';
import { AsyncLocalStorage } from 'node:async_hooks';

import { resolveTraceId } from '@nantis/shared';

import { validOrOmit } from './fields.js';
import type { AppLogger } from './logger.js';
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
 * Padrão da rota que atendeu a requisição (ex.: `/contacts/:id`), nunca a URL real.
 *
 * Segurança: a URL pode conter IDs de outras empresas, telefones ou texto na query; o padrão não.
 *
 * @param request a requisição (o Express preenche `route` quando alguma rota casou)
 * @returns o padrão da rota, ou `unmatched` quando nenhuma rota casou (404, erro no parser)
 */
export function routePatternOf(request: IncomingMessage): string {
  const route = (request as IncomingMessage & { route?: { path?: unknown } }).route;
  return typeof route?.path === 'string' ? route.path : 'unmatched';
}

/**
 * Cria o middleware que abre o contexto de correlação de cada requisição e registra o acesso.
 *
 * Regras: usa o `x-trace-id` recebido se válido (UUID ou hex de 16 a 32), senão gera um; devolve o
 * traceId no mesmo cabeçalho da resposta; ao terminar, registra método, padrão da rota, status e duração.
 * Segurança: o cabeçalho é validado com Zod (`resolveTraceId`); URL, query, corpo e cabeçalhos não vão
 * para o log.
 * Idempotência: sem efeitos além do log; repetir a requisição gera outra linha de log.
 *
 * @param logger logger da aplicação
 * @returns middleware no formato Express/Node (req, res, next)
 */
export function createTraceMiddleware(logger: AppLogger) {
  return (request: IncomingMessage, response: ServerResponse, next: () => void): void => {
    const context: TraceContext = {
      traceId: resolveTraceId(request.headers[TRACE_HEADER]),
      companyId: null,
      userId: null,
    };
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
          // Dados de tempo de execução: valida antes, para o modo estrito nunca lançar dentro do 'finish'.
          logger.info('http.request.completed', {
            method: validOrOmit('method', request.method),
            route: validOrOmit('route', routePatternOf(request)),
            status: validOrOmit('status', response.statusCode),
            durationMs: validOrOmit('durationMs', Math.round(performance.now() - startedAt)),
          });
        }),
      );
      next();
    });
  };
}
