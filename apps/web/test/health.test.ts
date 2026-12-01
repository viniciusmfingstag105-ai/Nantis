import { healthResponseSchema } from '@nantis/shared';
import { describe, expect, it } from 'vitest';

import { GET } from '../app/health/route';

describe('GET /health (web)', () => {
  it('responde status, versão e traceId no formato do esquema', async () => {
    const response = GET(new Request('http://localhost/health'));
    expect(response.status).toBe(200);
    const body = healthResponseSchema.parse(await response.json());
    expect(body).toMatchObject({ status: 'ok', version: '0.1.0' });
    expect(response.headers.get('x-trace-id')).toBe(body.traceId);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('reaproveita x-trace-id válido e descarta o inválido', async () => {
    const valid = GET(
      new Request('http://localhost/health', { headers: { 'x-trace-id': '0af7651916cd43dd8448eb211c80319c' } }),
    );
    expect(healthResponseSchema.parse(await valid.json()).traceId).toBe('0af7651916cd43dd8448eb211c80319c');

    const invalid = GET(new Request('http://localhost/health', { headers: { 'x-trace-id': '<script>' } }));
    expect(healthResponseSchema.parse(await invalid.json()).traceId).toMatch(/^[0-9a-f-]{36}$/);
  });
});
