import { describe, expect, it } from 'vitest';

import { runWithTraceContext } from '../src/logging/trace-context.js';
import { createMemoryLogger } from './helpers.js';

describe('logger', () => {
  it('escreve JSON com traceId e companyId do contexto', () => {
    const { logger, records } = createMemoryLogger();
    runWithTraceContext({ traceId: 'trace-1', companyId: null }, () => {
      logger.info('olá');
    });
    expect(records()[0]).toMatchObject({ level: 'info', msg: 'olá', traceId: 'trace-1', companyId: null });
  });

  it('usa traceId null fora de uma requisição', () => {
    const { logger, records } = createMemoryLogger();
    logger.info('boot');
    expect(records()[0]).toMatchObject({ traceId: null });
  });

  it('não deixa dado sensível chegar à saída (mensagem, objeto e erro)', () => {
    const { logger, lines } = createMemoryLogger();
    logger.info({ contact: { phone: '+55 11 98765-4321' }, note: 'cpf 123.456.789-09' }, 'e-mail ana@clinica.com');
    logger.error({ err: new Error('token Bearer abc123 recusado') }, 'falha');
    const output = lines.join('');
    for (const secret of ['98765-4321', '123.456.789-09', 'ana@clinica.com', 'abc123']) {
      expect(output).not.toContain(secret);
    }
  });
});
