import { healthResponseSchema, resolveTraceId } from '@nantis/shared';
import type { HealthResponse } from '@nantis/shared';
import { Controller, Get } from '@nestjs/common';

import { getTraceContext } from '../logging/trace-context.js';
import { APP_VERSION } from '../version.js';

@Controller('health')
export class HealthController {
  /**
   * Responde se a API está no ar, com a versão e o traceId da requisição.
   *
   * Regras: não toca em banco nem em integrações; serve para o monitor e o deploy.
   * Segurança: rota pública; não expõe nada além de status, versão e traceId.
   * Idempotência: sem efeitos colaterais.
   *
   * @returns `{ status: 'ok', version, traceId }`
   */
  @Get()
  getHealth(): HealthResponse {
    return healthResponseSchema.parse({
      status: 'ok',
      version: APP_VERSION,
      traceId: getTraceContext()?.traceId ?? resolveTraceId(undefined),
    });
  }
}
