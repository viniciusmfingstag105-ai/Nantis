import { z } from 'zod';

import { traceIdSchema } from './trace.js';

/**
 * Resposta pública de `GET /health` (API e web). Esquema de exemplo do padrão Zod da Nantis.
 *
 * Regras: objeto estrito; campo a mais é erro, para não vazar nada sem querer.
 */
export const healthResponseSchema = z.strictObject({
  status: z.literal('ok'),
  version: z.string().min(1),
  traceId: traceIdSchema,
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;
