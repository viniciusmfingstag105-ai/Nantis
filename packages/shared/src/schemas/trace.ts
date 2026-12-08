import { z } from 'zod';

/**
 * Formato aceito para um traceId vindo de fora (cabeçalho `x-trace-id`).
 *
 * Segurança: só UUID ou hexadecimal de 16 a 32 caracteres (ex.: trace-id do W3C). Isso impede
 * texto arbitrário no log e valores com cara de dado pessoal (CPF, telefone) ou de token, que
 * seriam alterados pelo mascaramento e quebrariam a correlação com o cliente.
 */
export const traceIdSchema = z.union([z.uuid(), z.string().regex(/^[0-9a-f]{16,32}$/i, 'traceId inválido')]);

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
