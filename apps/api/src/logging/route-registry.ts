/**
 * Registro dos padrões de rota que o campo `route` do log aceita (além de `unmatched`).
 *
 * Regras: montado uma vez na inicialização (`createApp`), a partir das rotas que o Nest mapeou no
 * Express. Antes disso o registro está vazio e só `unmatched` passa. Um padrão é código (ex.:
 * `/contacts/:id`), nunca a URL real: um caminho com dado de paciente não está no registro e é
 * descartado, mesmo com caracteres válidos.
 * Segurança: é a lista permitida do campo `route` (ADR-0002).
 */

// Sanidade dos padrões registrados: o padrão vem do código, mas não entra texto fora deste formato.
const ROUTE_PATTERN = /^\/[A-Za-z0-9/:_.{}*-]{0,200}$/;

let registered: ReadonlySet<string> = new Set();

/**
 * Substitui o registro de padrões de rota.
 *
 * Regras: chamado só na montagem da aplicação; padrão fora do formato é ignorado.
 * Idempotência: chamar de novo com os mesmos padrões deixa o mesmo registro.
 *
 * @param patterns padrões de rota mapeados (ex.: `/health`, `/contacts/:id`)
 */
export function registerRoutePatterns(patterns: Iterable<unknown>): void {
  const next = new Set<string>();
  for (const pattern of patterns) {
    if (typeof pattern === 'string' && ROUTE_PATTERN.test(pattern)) next.add(pattern);
  }
  registered = next;
}

/**
 * Confere se o valor é um padrão de rota registrado.
 *
 * @param value valor bruto do campo `route`
 * @returns true só para um padrão presente no registro
 */
export function isRegisteredRoutePattern(value: string): boolean {
  return registered.has(value);
}

/**
 * Lê os padrões das rotas que o Nest registrou no Express (a mesma fonte de `req.route.path`).
 *
 * Regras: chamar depois de `app.init()`; antes disso o roteador ainda não tem as rotas.
 * Segurança: lê só `route.path` das camadas de rota; nenhum dado de requisição.
 *
 * @param expressApp a instância do Express (`app.getHttpAdapter().getInstance()`)
 * @returns os padrões encontrados (vazio se a estrutura não for a esperada)
 */
export function expressRoutePatterns(expressApp: unknown): unknown[] {
  const router = (expressApp as { router?: { stack?: unknown } } | undefined)?.router;
  const stack = router?.stack;
  if (!Array.isArray(stack)) return [];
  return stack.map((layer: unknown) => (layer as { route?: { path?: unknown } } | undefined)?.route?.path);
}
