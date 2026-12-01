import { IncomingMessage } from 'node:http';
import { Socket } from 'node:net';

import { AppError } from '@nantis/shared';
import type { ArgumentsHost } from '@nestjs/common';
import type { HttpAdapterHost } from '@nestjs/core';
import { describe, expect, it } from 'vitest';

import { AllExceptionsFilter } from '../src/errors/all-exceptions.filter.js';
import { NestLoggerAdapter } from '../src/logging/logger.js';
import type { AppLogger, LogFields } from '../src/logging/logger.js';
import { createMemoryLogger } from './helpers.js';

/** Simula código não tipado (dado externo): o tipo LogFields não protege em tempo de execução. */
const untyped = (fields: Record<string, unknown>): LogFields => fields;

/** Executa a chamada e engole o erro do modo estrito, devolvendo a mensagem dele (se houver). */
function attempt(call: () => void): string {
  try {
    call();
    return '';
  } catch (error) {
    return error instanceof Error ? `${error.name} ${error.message}` : String(error);
  }
}

describe('reproduções da 2ª revisão (logger em modo produção: descarta)', () => {
  it('campos permitidos não aceitam conteúdo privado nem número sensível', () => {
    const { logger, lines } = createMemoryLogger({ strict: false });
    const leaky = untyped({ status: 'Paciente Maria Silva', context: 'CONVERSA_PRIVADA', count: 11987654321 });
    logger.info('app.started', leaky);
    logger.child(leaky).info('app.started');
    logger
      .child(untyped({ status: 200 }))
      .child(leaky)
      .info('app.started');
    const output = lines.join('');
    expect(output).not.toMatch(/Maria Silva|CONVERSA_PRIVADA|11987654321/);
  });

  it('nome de campo descartado não vai para o log; só a contagem', () => {
    const { logger, lines, records } = createMemoryLogger({ strict: false });
    logger.info('app.started', untyped({ 'Maria Silva pediu tratamento': true }));
    expect(lines.join('')).not.toContain('Maria Silva');
    expect(records()[0]).toMatchObject({ droppedCount: 1 });
    expect(records()[0]).not.toHaveProperty('droppedFields');
  });

  it('mensagem multilinha de erro não passa como frame da stack', () => {
    const { logger, lines } = createMemoryLogger({ strict: false });
    logger.error('http.request.failed', new Error('Falha\n    at Maria Silva: CONVERSA_PRIVADA'));
    expect(lines.join('')).not.toMatch(/Maria Silva|CONVERSA_PRIVADA/);
  });

  it('err.name personalizado não vai para errName', () => {
    const { logger, lines, records } = createMemoryLogger({ strict: false });
    const error = new Error('x');
    error.name = 'Maria Silva CONVERSA_PRIVADA';
    logger.error('http.request.failed', error);
    expect(lines.join('')).not.toMatch(/Maria Silva|CONVERSA_PRIVADA/);
    expect(records()[0]).toMatchObject({ errName: 'Error' });
  });

  it('err.name com toJSON não é serializado', () => {
    const { logger, lines } = createMemoryLogger({ strict: false });
    const error = new Error('x');
    Object.defineProperty(error, 'name', { value: { toJSON: () => ({ paciente: 'Maria Silva CONVERSA_PRIVADA' }) } });
    logger.error('http.request.failed', error);
    expect(lines.join('')).not.toMatch(/Maria Silva|CONVERSA_PRIVADA/);
  });

  it('em modo estrito (test/development), campo descartado lança erro sem expor nome nem valor', () => {
    const { logger, lines } = createMemoryLogger({ strict: true });
    const thrown = attempt(() => {
      logger.info('app.started', untyped({ 'Maria Silva pediu tratamento': 'CONVERSA_PRIVADA' }));
    });
    expect(thrown).not.toBe('');
    expect(thrown).not.toMatch(/Maria Silva|CONVERSA_PRIVADA/);
    expect(lines.join('')).not.toMatch(/Maria Silva|CONVERSA_PRIVADA/);
  });
});

describe('teste canário: o conteúdo privado não sai por nenhum caminho público', () => {
  const CANARY = 'CANARIO_PRIVADO_X9';
  const VALID_UUID = '0192f0c4-5b7e-7a3c-9d2e-4f6a8b1c3d5e'; // UUID v7
  const ALLOWED = ['code', 'status', 'method', 'route', 'durationMs', 'count', 'attempt', 'port', 'securityEvent'];

  function injectEverywhere(logger: AppLogger, lines: string[]): string[] {
    const thrown: string[] = [];
    const run = (call: () => void) => thrown.push(attempt(call));

    // Valor de cada campo permitido, de chaves ...Id e do contexto do Nest.
    for (const key of [...ALLOWED, 'context', 'contactId']) {
      run(() => {
        logger.info('app.started', untyped({ [key]: CANARY }));
      });
    }
    // Nome de campo.
    run(() => {
      logger.info('app.started', untyped({ [CANARY]: true }));
    });
    run(() => {
      logger.info('app.started', untyped({ [`${CANARY}Id`]: 'a1b2c3d4e5f60718' }));
    });
    // Chave ...Id fora do registro, com valor UUID válido: o nome da chave não pode chegar ao log.
    run(() => {
      logger.info('app.started', untyped({ [`${CANARY}Id`]: VALID_UUID }));
    });
    run(() => {
      logger.child(untyped({ [`${CANARY}Id`]: VALID_UUID })).info('app.started');
    });
    // child() e bindings encadeados.
    run(() => {
      logger.child(untyped({ status: CANARY })).info('app.started');
    });
    run(() => {
      logger.child(untyped({ [CANARY]: 'x' })).info('app.started');
    });
    run(() => {
      logger
        .child(untyped({ count: 1 }))
        .child(untyped({ context: CANARY }))
        .info('app.started');
    });
    // Erros: mensagem de uma e várias linhas, name, name com toJSON, cause, AggregateError.
    run(() => {
      logger.error('http.request.failed', new Error(CANARY));
    });
    run(() => {
      logger.error('http.request.failed', new Error(`x\n    at ${CANARY} (/app/dist/x.js:1:1)`));
    });
    run(() => {
      const error = new Error('x');
      error.name = CANARY;
      logger.error('http.request.failed', error);
    });
    run(() => {
      const error = new Error('x');
      Object.defineProperty(error, 'name', { value: { toJSON: () => CANARY } });
      logger.error('http.request.failed', error);
    });
    run(() => {
      logger.error('http.request.failed', new Error('x', { cause: CANARY }));
    });
    run(() => {
      logger.error('http.request.failed', new AggregateError([new Error(CANARY)], CANARY));
    });
    run(() => {
      logger.error('http.request.failed', CANARY);
    });
    // details de AppError, pelo filtro de exceções.
    const filter = new AllExceptionsFilter(
      { httpAdapter: { reply: () => undefined } } as unknown as HttpAdapterHost,
      logger,
    );
    const host = {
      getType: () => 'http',
      switchToHttp: () => ({ getRequest: () => new IncomingMessage(new Socket()), getResponse: () => ({}) }),
    } as unknown as ArgumentsHost;
    for (const details of [
      { name: CANARY },
      { contactId: CANARY },
      { [CANARY]: 'x' },
      { status: CANARY },
      { [`${CANARY}Id`]: VALID_UUID },
    ]) {
      run(() => {
        filter.catch(new AppError('VALIDATION_FAILED', details), host);
      });
    }
    // Adaptador do Nest: mensagem e contexto.
    const nest = new NestLoggerAdapter(logger);
    run(() => {
      nest.log(CANARY, CANARY);
    });
    run(() => {
      nest.error(new Error(CANARY), CANARY);
    });
    expect(lines.length).toBeGreaterThan(0);
    return thrown;
  }

  it('modo produção (descarta): CANARY não aparece em nenhuma linha de saída', () => {
    const { logger, lines } = createMemoryLogger({ strict: false });
    injectEverywhere(logger, lines);
    for (const line of lines) expect(line).not.toContain(CANARY);
  });

  it('modo estrito (lança): CANARY não aparece na saída nem nas mensagens dos erros lançados', () => {
    const { logger, lines } = createMemoryLogger({ strict: true });
    const thrown = injectEverywhere(logger, lines);
    for (const line of lines) expect(line).not.toContain(CANARY);
    for (const message of thrown) expect(message).not.toContain(CANARY);
  });
});
