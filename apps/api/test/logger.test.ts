import { AppError } from '@nantis/shared';
import { describe, expect, it } from 'vitest';

import { LogFieldError } from '../src/logging/logger.js';
import type { LogEvent, LogFields } from '../src/logging/logger.js';
import { runWithTraceContext } from '../src/logging/trace-context.js';
import { CONTACT_ID, CONVERSATION_ID, createMemoryLogger } from './helpers.js';

const phone = '+55 11 98765-4321';
const password = 'Segredo#123';

describe('AppLogger', () => {
  it('escreve JSON com evento fixo e traceId, companyId e userId do contexto', () => {
    const { logger, records } = createMemoryLogger();
    runWithTraceContext({ traceId: 'trace-1', companyId: 'company-1', userId: null }, () => {
      logger.info('app.started', { port: 4000 });
    });
    expect(records()[0]).toMatchObject({
      level: 'info',
      event: 'app.started',
      port: 4000,
      traceId: 'trace-1',
      companyId: 'company-1',
      userId: null,
    });
    expect(records()[0]).not.toHaveProperty('msg');
  });

  it('usa contexto null fora de uma requisição', () => {
    const { logger, records } = createMemoryLogger();
    logger.info('app.started');
    expect(records()[0]).toMatchObject({ traceId: null, companyId: null, userId: null });
  });

  it('aceita IDs e campos permitidos e descarta o resto, contando só a quantidade', () => {
    const { logger, records, lines } = createMemoryLogger({ strict: false });
    const fields = {
      contactId: CONTACT_ID,
      conversationId: CONVERSATION_ID,
      status: 200,
      name: 'PessoaExemplo',
      message: 'CONTEUDO_PRIVADO',
      nested: { ok: true },
    } as unknown as LogFields;
    logger.info('http.request.completed', fields);

    expect(records()[0]).toMatchObject({
      contactId: CONTACT_ID,
      conversationId: CONVERSATION_ID,
      status: 200,
      droppedCount: 3,
    });
    expect(lines.join('')).not.toMatch(/PessoaExemplo|CONTEUDO_PRIVADO/);
  });

  describe('chaves de ID: só as registradas, só com valor de ID', () => {
    it.each(['patientNameId', 'mariaSilvaId', 'appointmentId'])(
      'chave %s fora do registro é descartada mesmo com UUID',
      (key) => {
        const { logger, records, lines } = createMemoryLogger({ strict: false });
        logger.info('http.request.completed', { [key]: CONTACT_ID });
        expect(records()[0]).toMatchObject({ droppedCount: 1 });
        expect(lines.join('')).not.toContain(key);
      },
    );

    it.each(['bookingId', 'unitId', 'professionalId', 'skillId', 'skillVersionId', 'issueId', 'messageId'])(
      'chave registrada %s aceita UUID',
      (key) => {
        const { logger, records } = createMemoryLogger();
        logger.info('http.request.completed', { [key]: CONTACT_ID });
        expect(records()[0]).toMatchObject({ [key]: CONTACT_ID });
      },
    );

    it('contactId com UUID passa', () => {
      const { logger, records } = createMemoryLogger();
      logger.info('http.request.completed', { contactId: CONTACT_ID });
      expect(records()[0]).toMatchObject({ contactId: CONTACT_ID });
      expect(records()[0]).not.toHaveProperty('droppedCount');
    });

    it('contactId com "Maria Silva" é descartado e só entra na contagem droppedCount', () => {
      const { logger, records, lines } = createMemoryLogger({ strict: false });
      logger.info('http.request.completed', { contactId: 'Maria Silva' });
      expect(records()[0]).not.toHaveProperty('contactId');
      expect(records()[0]).toMatchObject({ droppedCount: 1 });
      expect(lines.join('')).not.toContain('Maria Silva');
    });

    it.each([CONTACT_ID, CONVERSATION_ID, '0123456789abcdef', 'a'.repeat(64)])(
      'aceita UUID ou hex de 16 a 64 com ao menos uma letra: %s',
      (value) => {
        const { logger, records } = createMemoryLogger();
        logger.info('http.request.completed', { conversationId: value });
        expect(records()[0]).toMatchObject({ conversationId: value });
      },
    );

    it('slotId numérico é descartado', () => {
      const { logger, records } = createMemoryLogger({ strict: false });
      logger.info('http.request.completed', { slotId: 42 as unknown as string });
      expect(records()[0]).not.toHaveProperty('slotId');
      expect(records()[0]).toMatchObject({ droppedCount: 1 });
    });

    it.each([11987654321, '11987654321'])('"11987654321" é descartado (número e texto): %j', (value) => {
      const { logger, records, lines } = createMemoryLogger({ strict: false });
      logger.info('http.request.completed', { contactId: value as string });
      expect(records()[0]).toMatchObject({ droppedCount: 1 });
      expect(lines.join('')).not.toContain('11987654321');
    });

    it('"987654321" é descartado', () => {
      const { logger, records, lines } = createMemoryLogger({ strict: false });
      logger.info('http.request.completed', { contactId: '987654321' });
      expect(records()[0]).toMatchObject({ droppedCount: 1 });
      expect(lines.join('')).not.toContain('987654321');
    });

    it.each([
      '1234567890123456', // 16 dígitos, sem letra
      'abcdef0123456', // hex curto demais (13)
      'a'.repeat(65),
      'conv-1',
      'Maria Silva',
      '',
      42,
      1.5,
      true,
      null,
    ])('descarta valor fora do formato: %j', (value) => {
      const { logger, records } = createMemoryLogger({ strict: false });
      logger.info('http.request.completed', { conversationId: value as string });
      expect(records()[0]).not.toHaveProperty('conversationId');
      expect(records()[0]).toMatchObject({ droppedCount: 1 });
    });
  });

  it('traceId, companyId e userId do contexto vencem os campos passados', () => {
    const { logger, records } = createMemoryLogger({ strict: false });
    runWithTraceContext({ traceId: 'real-trace', companyId: 'real-company', userId: 'real-user' }, () => {
      logger.info('app.started', { traceId: 'fake', companyId: 'fake', userId: 'fake' } as unknown as LogFields);
    });
    expect(records()[0]).toMatchObject({
      traceId: 'real-trace',
      companyId: 'real-company',
      userId: 'real-user',
      droppedCount: 3,
    });
  });

  it('child() só aceita chaves permitidas e o contexto continua vencendo', () => {
    const { logger, records, lines } = createMemoryLogger({ strict: false });
    const bindings = { conversationId: CONVERSATION_ID, phone, password, traceId: 'fake' } as unknown as LogFields;
    runWithTraceContext({ traceId: 'real-trace', companyId: null }, () => {
      logger.child(bindings).info('app.started');
    });
    expect(records()[0]).toMatchObject({ conversationId: CONVERSATION_ID, traceId: 'real-trace' });
    expect(records()[0]).not.toHaveProperty('phone');
    expect(lines.join('')).not.toContain(password);
  });

  it('registra erro só com nome, código e frames da stack, sem a mensagem', () => {
    const { logger, records, lines } = createMemoryLogger();
    logger.error('http.request.failed', new Error('GET /x?message=CONTEUDO_PRIVADO&name=PessoaExemplo'));
    logger.error('http.request.failed', new AppError('SCHED_SLOT_TAKEN'));

    const [unknownError, appError] = records();
    expect(unknownError).toMatchObject({ level: 'error', errName: 'Error' });
    expect(unknownError?.stack).toEqual(
      expect.arrayContaining([expect.stringMatching(/^apps\/api\/test\/logger\.test\.ts:\d+:\d+$/)]),
    );
    expect(appError).toMatchObject({ errName: 'AppError', code: 'SCHED_SLOT_TAKEN' });
    expect(lines.join('')).not.toMatch(/PessoaExemplo|CONTEUDO_PRIVADO/);
  });

  it('troca evento fora do catálogo por log.unknown_event', () => {
    const { logger, records } = createMemoryLogger();
    logger.info('texto livre qualquer' as LogEvent);
    expect(records()[0]).toMatchObject({ event: 'log.unknown_event' });
  });

  it('em NODE_ENV=test o modo estrito é o padrão: campo descartado lança LogFieldError', () => {
    expect(process.env.NODE_ENV).toBe('test');
    const { logger, lines } = createMemoryLogger();
    expect(() => {
      logger.info('app.started', { count: -1 });
    }).toThrow(LogFieldError);
    expect(lines).toHaveLength(0);
  });

  it('route: antes do registro de rotas estar pronto, só unmatched é aceito', () => {
    // Este arquivo não monta a aplicação, então o registro de padrões de rota está vazio.
    const { logger, records } = createMemoryLogger({ strict: false });
    logger.info('app.started', { route: 'unmatched' });
    logger.info('app.started', { route: '/health' });
    logger.info('app.started', { route: '/contacts/:id' });
    expect(records()[0]).toMatchObject({ route: 'unmatched' });
    expect(records()[0]).not.toHaveProperty('droppedCount');
    for (const record of records().slice(1)) {
      expect(record).toMatchObject({ droppedCount: 1 });
      expect(record).not.toHaveProperty('route');
    }
  });

  it('valida cada campo pelo próprio validador', () => {
    const { logger, records } = createMemoryLogger({ strict: false });
    logger.info('http.request.completed', {
      method: 'GET',
      route: 'unmatched',
      status: 200,
      durationMs: 12,
      code: 'NOT_FOUND',
      context: 'RoutesResolver',
    });
    expect(records()[0]).not.toHaveProperty('droppedCount');

    const invalid: Record<string, unknown>[] = [
      { method: 'PROPFIND' },
      { route: '/Contatos/Maria' },
      { status: 299 },
      { durationMs: 600_001 },
      { count: 100_001 },
      { attempt: 1.5 },
      { code: 'NAO_EXISTE' },
      { context: 'Paciente' },
      { securityEvent: false },
    ];
    for (const fields of invalid) logger.info('app.started', fields);
    for (const record of records().slice(1)) expect(record).toMatchObject({ droppedCount: 1 });
  });
});

describe('pino base (última camada)', () => {
  describe('reproduções da revisão', () => {
    it('interpolação %j não vaza telefone nem senha', () => {
      const { pino, lines } = createMemoryLogger();
      pino.info('payload %j', { phone, password });
      const output = lines.join('');
      expect(output).not.toContain('98765-4321');
      expect(output).not.toContain(password);
    });

    it('Error como primeiro argumento não vaza a senha da mensagem', () => {
      const { pino, lines } = createMemoryLogger();
      pino.info(new Error(`falhou com senha=${password}`));
      expect(lines.join('')).not.toContain(password);
    });

    it('bindings de logger filho não vazam campos sensíveis', () => {
      const { pino, lines } = createMemoryLogger();
      pino.child({ phone, password }).info('filho');
      const output = lines.join('');
      expect(output).not.toContain('98765-4321');
      expect(output).not.toContain(password);
    });

    it('traceId e companyId do contexto vencem os valores passados no payload', () => {
      const { pino, records } = createMemoryLogger();
      runWithTraceContext({ traceId: 'real-trace', companyId: 'real-company' }, () => {
        pino.info({ traceId: 'fake', companyId: 'fake' }, 'tentativa');
        pino.child({ traceId: 'fake-child' }).info('filho');
      });
      for (const record of records()) {
        expect(record).toMatchObject({ traceId: 'real-trace', companyId: 'real-company' });
      }
    });
  });

  it('não altera os campos de contexto, mesmo com cara de dado sensível', () => {
    const { pino, records } = createMemoryLogger();
    runWithTraceContext({ traceId: 'EAA0123456789ABCDEF01234', companyId: null }, () => {
      pino.info('ok');
    });
    expect(records()[0]).toMatchObject({ traceId: 'EAA0123456789ABCDEF01234' });
  });

  it('não deixa dado sensível chegar à saída (mensagem, objeto e erro)', () => {
    const { pino, lines } = createMemoryLogger();
    pino.info({ contact: { phone }, note: 'cpf 123.456.789-09' }, 'e-mail ana@clinica.com');
    pino.error({ err: new Error('token Bearer abc123 recusado') }, 'falha');
    const output = lines.join('');
    for (const secret of ['98765-4321', '123.456.789-09', 'ana@clinica.com', 'abc123']) {
      expect(output).not.toContain(secret);
    }
  });
});
