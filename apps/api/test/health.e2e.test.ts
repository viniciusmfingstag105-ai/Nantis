import type { INestApplication } from '@nestjs/common';
import { healthResponseSchema } from '@nantis/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createApp } from '../src/app.factory.js';
import { LogFieldError } from '../src/logging/logger.js';
import { createMemoryLogger } from './helpers.js';

const TRACE_HEX = '0af7651916cd43dd8448eb211c80319c';

describe('API (e2e)', () => {
  const memory = createMemoryLogger();
  let app: INestApplication;
  let baseUrl: string;

  // O log de acesso sai no evento 'finish', que pode chegar depois de o cliente receber a resposta.
  const waitForAccessLog = (traceId: string | null) =>
    vi.waitFor(() => {
      const log = memory.records().find((r) => r.traceId === traceId && r.event === 'http.request.completed');
      if (!log) throw new Error('log de acesso ainda não escrito');
      return log;
    });

  beforeAll(async () => {
    app = await createApp(memory.logger);
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
  });

  afterAll(async () => {
    await app.close();
  });

  describe('GET /health', () => {
    it('responde status, versão e traceId no formato do esquema', async () => {
      const response = await fetch(`${baseUrl}/health`);
      expect(response.status).toBe(200);
      const body = healthResponseSchema.parse(await response.json());
      expect(body.status).toBe('ok');
      expect(body.version).toBe('0.1.0');
      expect(response.headers.get('x-trace-id')).toBe(body.traceId);
    });

    it('reaproveita o x-trace-id válido recebido e registra o padrão da rota', async () => {
      const response = await fetch(`${baseUrl}/health`, { headers: { 'x-trace-id': TRACE_HEX } });
      const body = healthResponseSchema.parse(await response.json());
      expect(body.traceId).toBe(TRACE_HEX);
      expect(response.headers.get('x-trace-id')).toBe(TRACE_HEX);

      const accessLog = await waitForAccessLog(TRACE_HEX);
      expect(accessLog).toMatchObject({ method: 'GET', route: '/health', status: 200 });
    });

    it.each(['invalido com espaço', 'abc-123', '0123456789abcde'])(
      'gera um traceId novo quando o recebido é inválido: %s',
      async (incoming) => {
        const response = await fetch(`${baseUrl}/health`, { headers: { 'x-trace-id': incoming } });
        const body = healthResponseSchema.parse(await response.json());
        expect(body.traceId).not.toBe(incoming);
        expect(body.traceId).toMatch(/^[0-9a-f-]{36}$/);
      },
    );
  });

  it('responde NOT_FOUND para rota inexistente', async () => {
    const response = await fetch(`${baseUrl}/nao-existe`, { headers: { 'x-trace-id': TRACE_HEX } });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'NOT_FOUND', message: 'Recurso não encontrado.', ref: '0af765' });
  });

  it('responde VALIDATION_FAILED para JSON malformado', async () => {
    const response = await fetch(`${baseUrl}/health`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-trace-id': TRACE_HEX },
      body: '{"quebrado":',
    });
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: 'VALIDATION_FAILED', message: 'Dados inválidos.', ref: '0af765' });
  });

  describe('reproduções da revisão (HTTP)', () => {
    it('erro em rota inexistente não registra query, nomes nem conteúdo (message e stack)', async () => {
      const traceId = 'aaaaaaaaaaaaaaaa1111111111111111';
      await fetch(`${baseUrl}/nao-existe?message=CONTEUDO_PRIVADO&name=PessoaExemplo`, {
        headers: { 'x-trace-id': traceId },
      });
      await waitForAccessLog(traceId);
      const requestLogs = memory.records().filter((r) => r.traceId === traceId);
      expect(requestLogs.find((r) => r.event === 'http.request.failed')).toMatchObject({
        method: 'GET',
        route: 'unmatched',
        code: 'NOT_FOUND',
        status: 404,
      });
      const output = memory.lines.join('');
      expect(output).not.toContain('CONTEUDO_PRIVADO');
      expect(output).not.toContain('PessoaExemplo');
    });

    it.each(['EAA0123456789ABCDEF01234', '12345678909'])(
      'x-trace-id %s aparece idêntico na resposta e no log',
      async (incoming) => {
        const response = await fetch(`${baseUrl}/health`, { headers: { 'x-trace-id': incoming } });
        const responseTraceId = response.headers.get('x-trace-id');
        const accessLog = await waitForAccessLog(responseTraceId);
        expect(accessLog.traceId).toBe(responseTraceId);
        expect(memory.records().some((r) => r.traceId === '[REDACTED]' || r.traceId === '***.***.***-**')).toBe(false);
      },
    );
  });

  describe('registro de padrões de rota (montado a partir das rotas mapeadas do Nest)', () => {
    it("'/health' e 'unmatched' passam no campo route", () => {
      const before = memory.records().length;
      memory.logger.info('app.started', { route: '/health' });
      memory.logger.info('app.started', { route: 'unmatched' });
      expect(memory.records().slice(before)).toMatchObject([{ route: '/health' }, { route: 'unmatched' }]);
    });

    it.each(['/patients/canario_privado_x9', '/contacts/:id', '/health/', '/nao-existe'])(
      'caminho não registrado %s é descartado (modo estrito lança)',
      (route) => {
        const before = memory.lines.length;
        expect(() => {
          memory.logger.info('app.started', { route });
        }).toThrow(LogFieldError);
        expect(memory.lines.length).toBe(before);
      },
    );
  });

  it('não registra a query string no log de acesso', async () => {
    const traceId = 'bbbbbbbbbbbbbbbb2222222222222222';
    await fetch(`${baseUrl}/health?phone=11987654321`, { headers: { 'x-trace-id': traceId } });
    const accessLog = await waitForAccessLog(traceId);
    expect(accessLog).toMatchObject({ route: '/health' });
    expect(memory.lines.join('')).not.toContain('11987654321');
  });
});
