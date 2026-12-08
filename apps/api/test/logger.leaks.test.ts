import { IncomingMessage } from 'node:http';
import type { ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { fileURLToPath } from 'node:url';

import { AppError, ErrorCodes } from '@nantis/shared';
import type { ArgumentsHost } from '@nestjs/common';
import type { HttpAdapterHost } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';

import { AllExceptionsFilter } from '../src/errors/all-exceptions.filter.js';
import { NestLoggerAdapter, describeError } from '../src/logging/logger.js';
import type { AppLogger, LogFields } from '../src/logging/logger.js';
import { runWithTraceContext } from '../src/logging/trace-context.js';
import { createTraceMiddleware } from '../src/logging/trace.middleware.js';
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

/** Erro criado dentro de uma função cujo nome é o texto dado: o nome aparece no frame do V8. */
function errorFromFunctionNamed(name: string): Error {
  const factory = { [name]: () => new Error('safe') };
  const create = factory[name];
  if (create === undefined) throw new TypeError('fábrica ausente');
  return create();
}

/** `details` com getter que lança (enumerável, como na reprodução). */
function throwingGetter(key: string, text: string): Record<string, unknown> {
  return Object.defineProperty({}, key, {
    enumerable: true,
    get() {
      throw new Error(text);
    },
  });
}

// Caminho absoluto dentro do monorepo, com o canário no nome, de um arquivo que não existe.
const MISSING_FILE = fileURLToPath(new URL('../src/CANARIO_PRIVADO_X9.ts', import.meta.url));
// Arquivo real (este teste), para provar que frames legítimos continuam passando.
const THIS_FILE = fileURLToPath(import.meta.url);

/** Erro com stack forjada: frames apontando para os arquivos dados. */
function errorWithFrames(...files: string[]): Error {
  const error = new Error('safe');
  error.stack = ['Error: safe', ...files.map((file, index) => `    at handler (${file}:${index + 1}:2)`)].join('\n');
  return error;
}

/** AppError cujo getter de `http` lança o erro dado: força o fallback do filtro. */
function appErrorWithThrowingHttp(thrown: Error): AppError {
  const error = new AppError('VALIDATION_FAILED');
  Object.defineProperty(error, 'http', {
    get() {
      throw thrown;
    },
  });
  return error;
}

/** `details` como Proxy que lança em qualquer operação. */
function throwingProxy(text: string): Record<string, unknown> {
  const boom = () => {
    throw new Error(text);
  };
  return new Proxy({}, { ownKeys: boom, getOwnPropertyDescriptor: boom, get: boom, has: boom });
}

// Frame no formato "caminho/relativo:linha:coluna"; nunca "at", nome de função nem "node:".
const RELATIVE_FRAME = /^[\w.@+-]+(?:\/[\w.@+-]+)*:\d+:\d+$/;

describe.each([
  { mode: 'produção (descarta)', strict: false },
  { mode: 'estrito (lança)', strict: true },
])('reproduções da revisão final — modo $mode', ({ strict }) => {
  const CANARY = 'CANARIO_PRIVADO_X9';

  function setupFilter() {
    const memory = createMemoryLogger({ strict });
    const reply = vi.fn<(response: unknown, body: unknown, status: number) => void>();
    const filter = new AllExceptionsFilter({ httpAdapter: { reply } } as unknown as HttpAdapterHost, memory.logger);
    const response = {};
    const host = {
      getType: () => 'http',
      switchToHttp: () => ({ getRequest: () => new IncomingMessage(new Socket()), getResponse: () => response }),
    } as unknown as ArgumentsHost;
    const run = (exception: unknown) => {
      runWithTraceContext({ traceId: 'abcdef123456', companyId: null, userId: null }, () => {
        filter.catch(exception, host);
      });
    };
    return { ...memory, reply, response, run };
  }

  it('nome de função na stack não vai para o log; cada frame vira caminho relativo:linha:coluna', () => {
    const { logger, lines, records } = createMemoryLogger({ strict });
    logger.error('http.request.failed', errorFromFunctionNamed(CANARY));
    // Nome com parênteses e caminho falso dentro dele também não pode passar.
    logger.error('http.request.failed', errorFromFunctionNamed(`x (/app/${CANARY}.js:1:1)`));

    expect(lines.join('')).not.toContain(CANARY);
    for (const record of records()) {
      expect(record.stack).toEqual(
        expect.arrayContaining([expect.stringMatching(/^apps\/api\/test\/logger\.leaks\.test\.ts:\d+:\d+$/)]),
      );
      for (const frame of record.stack as string[]) expect(frame).not.toMatch(/^at |[ ()]/);
    }
    // Formato exato antes do mascaramento do pino (que pode trocar "@" de caminhos do pnpm por "***").
    for (const name of [CANARY, `x (/app/${CANARY}.js:1:1)`]) {
      const stack = describeError(errorFromFunctionNamed(name)).stack ?? [];
      expect(stack.length).toBeGreaterThan(0);
      for (const frame of stack) expect(frame).toMatch(RELATIVE_FRAME);
    }
  });

  it('getter que lança em AppError.details: o filtro responde normalmente e não registra o canário', () => {
    const { reply, response, run, lines, records } = setupFilter();
    run(new AppError('VALIDATION_FAILED', throwingGetter('ignored', CANARY)));

    expect(reply).toHaveBeenCalledTimes(1);
    expect(reply).toHaveBeenCalledWith(
      response,
      { error: 'VALIDATION_FAILED', message: ErrorCodes.VALIDATION_FAILED.message, ref: 'abcdef' },
      ErrorCodes.VALIDATION_FAILED.http,
    );
    expect(records()[0]).toMatchObject({ event: 'http.request.failed', code: 'VALIDATION_FAILED' });
    expect(lines.join('')).not.toContain(CANARY);
  });

  it('getter numa chave de ID e Proxy que lança em details: o filtro responde normalmente', () => {
    const { reply, run, lines } = setupFilter();
    run(new AppError('VALIDATION_FAILED', throwingGetter('contactId', CANARY)));
    run(new AppError('VALIDATION_FAILED', throwingProxy(CANARY)));

    expect(reply).toHaveBeenCalledTimes(2);
    for (const call of reply.mock.calls) {
      expect(call.slice(1)).toEqual([
        { error: 'VALIDATION_FAILED', message: ErrorCodes.VALIDATION_FAILED.message, ref: 'abcdef' },
        ErrorCodes.VALIDATION_FAILED.http,
      ]);
    }
    expect(lines.join('')).not.toContain(CANARY);
  });

  it('falha inesperada dentro do filtro: catch() não lança e responde INTERNAL_ERROR uma vez', () => {
    const { reply, response, run, lines } = setupFilter();
    const error = new AppError('VALIDATION_FAILED');
    Object.defineProperty(error, 'http', {
      get() {
        throw new Error(CANARY);
      },
    });

    expect(() => {
      run(error);
    }).not.toThrow();
    expect(reply).toHaveBeenCalledTimes(1);
    expect(reply).toHaveBeenCalledWith(
      response,
      { error: 'INTERNAL_ERROR', message: ErrorCodes.INTERNAL_ERROR.message, ref: 'abcdef' },
      500,
    );
    expect(lines.join('')).not.toContain(CANARY);
  });

  it('frame com arquivo inexistente dentro do monorepo é descartado; frames reais continuam', () => {
    const { logger, lines, records } = createMemoryLogger({ strict });
    logger.error('http.request.failed', errorWithFrames(MISSING_FILE, THIS_FILE));

    expect(lines.join('')).not.toContain(CANARY);
    expect(records()[0]?.stack).toEqual([expect.stringMatching(/^apps\/api\/test\/logger\.leaks\.test\.ts:2:2$/)]);
  });

  it('frame com arquivo inexistente também não sai por http.filter.failed', () => {
    const { reply, run, lines, records } = setupFilter();
    run(appErrorWithThrowingHttp(errorWithFrames(MISSING_FILE)));

    expect(reply).toHaveBeenCalledTimes(1);
    expect(records().find((r) => r.event === 'http.filter.failed')).toBeDefined();
    expect(lines.join('')).not.toContain(CANARY);
  });

  it('frame node: inventado é descartado, direto e via http.filter.failed', () => {
    const { logger, lines, records } = createMemoryLogger({ strict });
    logger.error('http.request.failed', errorWithFrames(`node:${CANARY}`, THIS_FILE));
    expect(records()[0]?.stack).toEqual([expect.stringMatching(/^apps\/api\/test\/logger\.leaks\.test\.ts:2:2$/)]);
    expect(lines.join('')).not.toContain(CANARY);

    const viaFilter = setupFilter();
    viaFilter.run(appErrorWithThrowingHttp(errorWithFrames(`node:${CANARY}`)));
    expect(viaFilter.reply).toHaveBeenCalledTimes(1);
    expect(viaFilter.records().find((r) => r.event === 'http.filter.failed')).toBeDefined();
    expect(viaFilter.lines.join('')).not.toContain(CANARY);
  });

  it('frames node: reais também são omitidos', () => {
    const { logger, records } = createMemoryLogger({ strict });
    logger.error(
      'http.request.failed',
      errorWithFrames('node:internal/process/task_queues', 'node:internal/modules/esm/loader', THIS_FILE),
    );
    expect(records()[0]?.stack).toEqual([expect.stringMatching(/^apps\/api\/test\/logger\.leaks\.test\.ts:3:2$/)]);
  });

  it('no máximo 15 frames são registrados', () => {
    const { logger, records } = createMemoryLogger({ strict });
    logger.error('http.request.failed', errorWithFrames(...Array.from({ length: 40 }, () => THIS_FILE)));
    expect(records()[0]?.stack).toHaveLength(15);
  });

  it('fallback fora do AsyncLocalStorage usa o contexto da requisição (WeakMap): mesmo traceId da resposta', () => {
    const memory = createMemoryLogger({ strict });
    const reply = vi.fn<(response: unknown, body: unknown, status: number) => void>();
    const filter = new AllExceptionsFilter({ httpAdapter: { reply } } as unknown as HttpAdapterHost, memory.logger);
    const request = new IncomingMessage(new Socket());
    request.headers['x-trace-id'] = 'abcdef1234567890';
    const fakeResponse = { setHeader: () => undefined, on: () => undefined } as unknown as ServerResponse;
    // O middleware guarda o contexto da requisição; o filtro roda depois, fora do contexto assíncrono.
    createTraceMiddleware(memory.logger)(request, fakeResponse, () => undefined);
    const host = {
      getType: () => 'http',
      switchToHttp: () => ({ getRequest: () => request, getResponse: () => ({}) }),
    } as unknown as ArgumentsHost;

    filter.catch(appErrorWithThrowingHttp(new Error(CANARY)), host);

    expect(reply).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ ref: 'abcdef' }), 500);
    expect(memory.records().find((r) => r.event === 'http.filter.failed')).toMatchObject({
      traceId: 'abcdef1234567890',
      code: 'INTERNAL_ERROR',
    });
    expect(memory.lines.join('')).not.toContain(CANARY);
  });

  it('route com caminho real é descartado', () => {
    const { logger, lines, records } = createMemoryLogger({ strict });
    const thrown = attempt(() => {
      logger.info('app.started', { route: '/patients/canario_privado_x9' });
    });

    expect(lines.join('').toLowerCase()).not.toContain(CANARY.toLowerCase());
    expect(thrown.toLowerCase()).not.toContain(CANARY.toLowerCase());
    if (strict) expect(thrown).toMatch(/LogFieldError/);
    else expect(records()[0]).toMatchObject({ droppedCount: 1 });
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
    // Nome de função num frame real da stack (com e sem caminho falso dentro do nome).
    run(() => {
      logger.error('http.request.failed', errorFromFunctionNamed(CANARY));
    });
    run(() => {
      logger.error('http.request.failed', errorFromFunctionNamed(`x (/app/${CANARY}.js:1:1)`));
    });
    // Frame com arquivo inexistente dentro do monorepo (canário no nome do arquivo).
    run(() => {
      logger.error('http.request.failed', errorWithFrames(MISSING_FILE));
    });
    // Frame node: inventado, com o canário no nome do "módulo".
    run(() => {
      logger.error('http.request.failed', errorWithFrames(`node:${CANARY}`));
    });
    // route com caminho real (minúsculas, dentro do formato de caractere de rota).
    run(() => {
      logger.info('app.started', { route: `/patients/${CANARY.toLowerCase()}` });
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
      // Getters e Proxy que lançam: o filtro não pode cair nem registrar o texto.
      throwingGetter('ignored', CANARY),
      throwingGetter('contactId', CANARY),
      throwingProxy(CANARY),
    ]) {
      run(() => {
        filter.catch(new AppError('VALIDATION_FAILED', details), host);
      });
    }
    // Fallback do filtro (http.filter.failed): stack com arquivo inexistente e contexto vindo do WeakMap.
    const traced = new IncomingMessage(new Socket());
    traced.headers['x-trace-id'] = 'abcdef1234567890';
    createTraceMiddleware(logger)(
      traced,
      { setHeader: () => undefined, on: () => undefined } as unknown as ServerResponse,
      () => undefined,
    );
    const tracedHost = {
      getType: () => 'http',
      switchToHttp: () => ({ getRequest: () => traced, getResponse: () => ({}) }),
    } as unknown as ArgumentsHost;
    run(() => {
      filter.catch(appErrorWithThrowingHttp(errorWithFrames(MISSING_FILE)), tracedHost);
    });
    run(() => {
      filter.catch(appErrorWithThrowingHttp(new Error(CANARY)), tracedHost);
    });
    run(() => {
      filter.catch(appErrorWithThrowingHttp(errorWithFrames(`node:${CANARY}`)), tracedHost);
    });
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
    for (const line of lines) expect(line.toLowerCase()).not.toContain(CANARY.toLowerCase());
  });

  it('modo estrito (lança): CANARY não aparece na saída nem nas mensagens dos erros lançados', () => {
    const { logger, lines } = createMemoryLogger({ strict: true });
    const thrown = injectEverywhere(logger, lines);
    for (const line of lines) expect(line.toLowerCase()).not.toContain(CANARY.toLowerCase());
    for (const message of thrown) expect(message.toLowerCase()).not.toContain(CANARY.toLowerCase());
  });
});
