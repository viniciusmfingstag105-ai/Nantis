import { IncomingMessage } from 'node:http';
import { Socket } from 'node:net';

import { AppError } from '@nantis/shared';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { ArgumentsHost } from '@nestjs/common';
import type { HttpAdapterHost } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';

import { AllExceptionsFilter, toAppError } from '../src/errors/all-exceptions.filter.js';
import { runWithTraceContext } from '../src/logging/trace-context.js';
import { CONTACT_ID, SLOT_ID, createMemoryLogger } from './helpers.js';

function setup() {
  const reply = vi.fn<(response: unknown, body: unknown, status: number) => void>();
  const adapterHost = { httpAdapter: { reply } } as unknown as HttpAdapterHost;
  const memory = createMemoryLogger();
  const filter = new AllExceptionsFilter(adapterHost, memory.logger);
  const response = {};
  const host = {
    getType: () => 'http',
    switchToHttp: () => ({
      getRequest: () => new IncomingMessage(new Socket()),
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
    run(new AppError('SCHED_SLOT_TAKEN', { slotId: SLOT_ID }));

    expect(reply).toHaveBeenCalledWith(
      response,
      { error: 'SCHED_SLOT_TAKEN', message: 'Este horário acabou de ser ocupado.', ref: 'abcdef' },
      409,
    );
    expect(records()[0]).toMatchObject({
      level: 'warn',
      event: 'http.request.failed',
      code: 'SCHED_SLOT_TAKEN',
      status: 409,
      slotId: SLOT_ID,
    });
  });

  it('registra só os campos permitidos de details', () => {
    const { run, records, lines } = setup();
    run(new AppError('VALIDATION_FAILED', { contactId: CONTACT_ID, name: 'PessoaExemplo' }));
    // details: só chaves ...Id válidas; o resto é ignorado em silêncio (o filtro nunca pode lançar).
    expect(records()[0]).toMatchObject({ contactId: CONTACT_ID });
    expect(records()[0]).not.toHaveProperty('name');
    expect(records()[0]).not.toHaveProperty('droppedCount');
    expect(lines.join('')).not.toContain('PessoaExemplo');
  });

  it('transforma erro desconhecido em INTERNAL_ERROR sem vazar o detalhe na resposta', () => {
    const { reply, response, run, records } = setup();
    run(new Error('falha interna do driver: senha=xyz cpf 123.456.789-09'));

    expect(reply).toHaveBeenCalledWith(
      response,
      { error: 'INTERNAL_ERROR', message: 'Erro inesperado.', ref: 'abcdef' },
      500,
    );
    expect(JSON.stringify(reply.mock.calls[0]?.[1])).not.toContain('driver');

    const log = records()[0];
    expect(log).toMatchObject({ level: 'error', code: 'INTERNAL_ERROR', errName: 'Error', traceId: 'abcdef123456' });
    // Frames como caminho relativo à raiz:linha:coluna, sem "at" nem nome de função.
    expect(log?.stack).toEqual(
      expect.arrayContaining([expect.stringMatching(/^apps\/api\/test\/all-exceptions\.filter\.test\.ts:\d+:\d+$/)]),
    );
    for (const frame of log?.stack as string[]) expect(frame).not.toMatch(/^at |[ ()]/);
    // A mensagem de erro desconhecido não vai para o log, nem na stack.
    expect(JSON.stringify(log)).not.toMatch(/driver|xyz|123\.456\.789-09/);
  });

  it('responde TENANT_MISMATCH de forma idêntica a NOT_FOUND, mas registra o evento de segurança', () => {
    const tenant = setup();
    tenant.run(new AppError('TENANT_MISMATCH', { attemptedCompanyId: CONTACT_ID }));
    const notFound = setup();
    notFound.run(new AppError('NOT_FOUND'));

    expect(tenant.reply.mock.calls[0]?.slice(1)).toEqual(notFound.reply.mock.calls[0]?.slice(1));
    expect(tenant.reply).toHaveBeenCalledWith(
      tenant.response,
      { error: 'NOT_FOUND', message: 'Recurso não encontrado.', ref: 'abcdef' },
      404,
    );
    expect(tenant.records()[0]).toMatchObject({ level: 'warn', code: 'TENANT_MISMATCH', securityEvent: true });
    expect(notFound.records()[0]).not.toHaveProperty('securityEvent');
  });

  it('registra attemptedCompanyId no log do TENANT_MISMATCH, junto com securityEvent, mas não na resposta', () => {
    const attemptedCompanyId = '0192f0c4-5b7e-7a3c-9d2e-4f6a8b1c3d5e';
    const { reply, run, records } = setup();
    run(new AppError('TENANT_MISMATCH', { attemptedCompanyId }));

    expect(records()[0]).toMatchObject({
      level: 'warn',
      event: 'http.request.failed',
      code: 'TENANT_MISMATCH',
      securityEvent: true,
      attemptedCompanyId,
    });
    expect(records()[0]).not.toHaveProperty('droppedCount');
    // A resposta continua idêntica à de NOT_FOUND: o ID tentado nunca vai para o cliente.
    expect(JSON.stringify(reply.mock.calls[0])).not.toContain(attemptedCompanyId);
  });

  it('descarta attemptedCompanyId fora do formato de ID, sem derrubar o filtro', () => {
    const { reply, run, records, lines } = setup();
    run(new AppError('TENANT_MISMATCH', { attemptedCompanyId: 'Clinica Maria Silva' }));

    expect(reply).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ error: 'NOT_FOUND' }), 404);
    expect(records()[0]).toMatchObject({ code: 'TENANT_MISMATCH', securityEvent: true });
    expect(records()[0]).not.toHaveProperty('attemptedCompanyId');
    expect(lines.join('')).not.toContain('Maria Silva');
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
