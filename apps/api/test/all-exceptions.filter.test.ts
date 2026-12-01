import type { IncomingMessage } from 'node:http';

import { AppError } from '@nantis/shared';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { ArgumentsHost } from '@nestjs/common';
import type { HttpAdapterHost } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';

import { AllExceptionsFilter, toAppError } from '../src/errors/all-exceptions.filter.js';
import { runWithTraceContext } from '../src/logging/trace-context.js';
import { createMemoryLogger } from './helpers.js';

function setup() {
  const reply = vi.fn();
  const adapterHost = { httpAdapter: { reply } } as unknown as HttpAdapterHost;
  const memory = createMemoryLogger();
  const filter = new AllExceptionsFilter(adapterHost, memory.logger);
  const response = {};
  const host = {
    getType: () => 'http',
    switchToHttp: () => ({
      getRequest: () => ({}) as IncomingMessage,
      getResponse: () => response,
    }),
  } as unknown as ArgumentsHost;
  const run = (exception: unknown) => {
    runWithTraceContext({ traceId: 'abcdef123456', companyId: null }, () => {
      filter.catch(exception, host);
    });
  };
  return { reply, response, run, ...memory };
}

describe('AllExceptionsFilter', () => {
  it('responde AppError com o corpo público e o status do catálogo', () => {
    const { reply, response, run, records } = setup();
    run(new AppError('SCHED_SLOT_TAKEN', { slotId: 'slot-interno' }));

    expect(reply).toHaveBeenCalledWith(
      response,
      { error: 'SCHED_SLOT_TAKEN', message: 'Este horário acabou de ser ocupado.', ref: 'abcdef' },
      409,
    );
    expect(records()[0]).toMatchObject({ level: 'warn', code: 'SCHED_SLOT_TAKEN', details: { slotId: 'slot-interno' } });
  });

  it('transforma erro desconhecido em INTERNAL_ERROR sem vazar o detalhe na resposta', () => {
    const { reply, response, run, records } = setup();
    run(new Error('falha interna do driver: senha=xyz cpf 123.456.789-09'));

    expect(reply).toHaveBeenCalledWith(
      response,
      { error: 'INTERNAL_ERROR', message: 'Erro inesperado.', ref: 'abcdef' },
      500,
    );
    const [publicBody] = reply.mock.calls[0]?.slice(1) ?? [];
    expect(JSON.stringify(publicBody)).not.toContain('driver');

    const log = records()[0];
    expect(log).toMatchObject({ level: 'error', code: 'INTERNAL_ERROR', traceId: 'abcdef123456' });
    expect(JSON.stringify(log)).toContain('falha interna do driver');
    expect(JSON.stringify(log)).not.toContain('123.456.789-09');
    expect(JSON.stringify(log)).not.toContain('xyz');
  });

  it('trata valores lançados que não são Error', () => {
    const { reply, run } = setup();
    run('texto solto');
    expect(reply).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ error: 'INTERNAL_ERROR' }), 500);
  });
});

describe('toAppError', () => {
  it('mapeia 404 e 400 do Nest para códigos do catálogo', () => {
    expect(toAppError(new NotFoundException()).code).toBe('NOT_FOUND');
    expect(toAppError(new BadRequestException()).code).toBe('VALIDATION_FAILED');
  });
});
