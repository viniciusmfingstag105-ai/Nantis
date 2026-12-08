import { healthResponseSchema, resolveTraceId } from '@nantis/shared';

import packageJson from '../../package.json';

export const dynamic = 'force-dynamic';

/**
 * Responde se o painel está no ar, com a versão e o traceId da requisição.
 *
 * Regras: mesmo formato do /health da API (`healthResponseSchema`); não chama a API nem o banco.
 * Segurança: rota pública; o `x-trace-id` recebido só é aceito se passar no esquema Zod.
 * Idempotência: sem efeitos colaterais.
 *
 * @param request requisição recebida
 * @returns JSON `{ status: 'ok', version, traceId }` e o cabeçalho `x-trace-id`
 */
export function GET(request: Request): Response {
  const traceId = resolveTraceId(request.headers.get('x-trace-id'));
  const body = healthResponseSchema.parse({ status: 'ok', version: packageJson.version, traceId });
  return Response.json(body, { headers: { 'x-trace-id': traceId, 'cache-control': 'no-store' } });
}
