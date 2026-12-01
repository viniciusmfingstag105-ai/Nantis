import { z } from 'zod';

/**
 * Formato aceito para um traceId vindo de fora (cabeçalho `x-trace-id`).
 *
 * Segurança: só letras, dígitos, `-` e `_`, até 64 caracteres. Impede quebra de linha e
 * texto arbitrário entrando no log por um cabeçalho controlado pelo cliente.
 */
export const traceIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'traceId inválido');

export type TraceId = z.infer<typeof traceIdSchema>;

/**
 * Usa o traceId recebido se for válido; caso contrário, gera um novo.
 *
 * Regras: cabeçalho ausente, repetido (array) ou fora do formato gera um UUID novo, sem erro,
 * porque o traceId é só para correlação e não pode derrubar a requisição.
 * Segurança: valida com `traceIdSchema` antes de aceitar.
 * Idempotência: chamadas com o mesmo valor válido devolvem o mesmo valor; sem valor, cada chamada gera outro.
 *
 * @param incoming valor bruto do cabeçalho `x-trace-id` (qualquer tipo)
 * @returns o traceId a usar na requisição
 */
export function resolveTraceId(incoming: unknown): TraceId {
  const parsed = traceIdSchema.safeParse(incoming);
  return parsed.success ? parsed.data : crypto.randomUUID();
}
