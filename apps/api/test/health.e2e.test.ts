import type { INestApplication } from '@nestjs/common';
import { healthResponseSchema } from '@nantis/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from '../src/app.factory.js';
import { createMemoryLogger } from './helpers.js';

describe('API (e2e)', () => {
  const memory = createMemoryLogger();
  let app: INestApplication;
  let baseUrl: string;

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

    it('reaproveita o x-trace-id válido recebido e o usa no log', async () => {
      const response = await fetch(`${baseUrl}/health`, { headers: { 'x-trace-id': 'abc-123' } });
      const body = healthResponseSchema.parse(await response.json());
      expect(body.traceId).toBe('abc-123');
      expect(response.headers.get('x-trace-id')).toBe('abc-123');

      const accessLog = memory.records().find((r) => r.traceId === 'abc-123' && r.msg === 'requisição concluída');
      expect(accessLog).toMatchObject({ method: 'GET', path: '/health', status: 200 });
    });

    it('gera um traceId novo quando o recebido é inválido', async () => {
      const response = await fetch(`${baseUrl}/health`, { headers: { 'x-trace-id': 'invalido com espaço' } });
      const body = healthResponseSchema.parse(await response.json());
      expect(body.traceId).toMatch(/^[0-9a-f-]{36}$/);
    });
  });

  it('responde NOT_FOUND para rota inexistente', async () => {
    const response = await fetch(`${baseUrl}/nao-existe`, { headers: { 'x-trace-id': 'trace-404' } });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'NOT_FOUND', message: 'Recurso não encontrado.', ref: 'trace-' });
  });

  it('responde VALIDATION_FAILED para JSON malformado', async () => {
    const response = await fetch(`${baseUrl}/health`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-trace-id': 'trace-json' },
      body: '{"quebrado":',
    });
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: 'VALIDATION_FAILED', message: 'Dados inválidos.', ref: 'trace-' });
  });

  it('não registra a query string no log de acesso', async () => {
    await fetch(`${baseUrl}/health?phone=11987654321`, { headers: { 'x-trace-id': 'trace-query' } });
    const accessLog = memory.records().find((r) => r.traceId === 'trace-query' && r.msg === 'requisição concluída');
    expect(accessLog).toMatchObject({ path: '/health' });
    expect(memory.lines.join('')).not.toContain('11987654321');
  });
});
