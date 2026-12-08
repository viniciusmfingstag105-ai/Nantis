import { AsyncLocalStorage } from 'node:async_hooks';

/** Contexto de correlação de uma requisição (ou, no futuro, de um job da fila). */
export interface TraceContext {
  readonly traceId: string;
  /** Preenchido pela autenticação (próxima etapa). Até lá, sempre `null`. */
  companyId: string | null;
  /** Preenchido pela autenticação (próxima etapa). Até lá, sempre `null`. */
  userId?: string | null;
}

const storage = new AsyncLocalStorage<TraceContext>();

/**
 * Executa `fn` com o contexto de correlação disponível para todo código assíncrono que ela disparar.
 *
 * Regras: é o único jeito de definir traceId/companyId/userId; os logs leem daqui e esses valores
 * vencem qualquer campo passado ao logger.
 * Segurança: o companyId daqui virá sempre do contexto autenticado, nunca do cliente (regra 1).
 *
 * @param context traceId e companyId da requisição
 * @param fn código a executar dentro do contexto
 * @returns o retorno de `fn`
 */
export function runWithTraceContext<T>(context: TraceContext, fn: () => T): T {
  return storage.run(context, fn);
}

/**
 * Lê o contexto de correlação atual.
 *
 * @returns o contexto, ou `undefined` fora de uma requisição (boot, testes unitários)
 */
export function getTraceContext(): TraceContext | undefined {
  return storage.getStore();
}
