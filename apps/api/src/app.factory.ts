import 'reflect-metadata';

import type { INestApplication } from '@nestjs/common';
import { HttpAdapterHost, NestFactory } from '@nestjs/core';
import type { AppLogger } from './logging/logger.js';

import { AppModule } from './app.module.js';
import { AllExceptionsFilter } from './errors/all-exceptions.filter.js';
import { NestLoggerAdapter } from './logging/logger.js';
import { createTraceMiddleware } from './logging/trace.middleware.js';

/**
 * Monta a aplicação Nest com logger, middleware de traceId e filtro global de exceções.
 *
 * Regras: usado pelo `main.ts` e pelos testes, para os dois rodarem exatamente a mesma montagem.
 *
 * @param logger logger da aplicação
 * @returns a aplicação pronta para `listen`
 */
export async function createApp(logger: AppLogger): Promise<INestApplication> {
  // As opções do Nest são declaradas como classe só com campos públicos; o literal é o uso documentado.
  // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment
  const app = await NestFactory.create(AppModule, { logger: new NestLoggerAdapter(logger) });
  app.use(createTraceMiddleware(logger));
  app.useGlobalFilters(new AllExceptionsFilter(app.get(HttpAdapterHost), logger));
  app.enableShutdownHooks();
  return app;
}
