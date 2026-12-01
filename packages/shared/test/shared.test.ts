import { describe, expect, it } from 'vitest';

import { AppError, healthResponseSchema, resolveTraceId } from '../src/index.js';

describe('resolveTraceId', () => {
  it('aceita um traceId válido', () => {
    expect(resolveTraceId('abc-123_X')).toBe('abc-123_X');
  });

  it.each([undefined, '', 'com espaço', 'quebra\nde linha', 'a'.repeat(65), ['abc', 'def'], 42])(
    'gera um UUID novo quando o valor é inválido: %j',
    (incoming) => {
      expect(resolveTraceId(incoming)).toMatch(/^[0-9a-f-]{36}$/);
    },
  );
});

describe('healthResponseSchema', () => {
  it('rejeita campos extras', () => {
    const result = healthResponseSchema.safeParse({ status: 'ok', version: '1.0.0', traceId: 'abc', extra: 1 });
    expect(result.success).toBe(false);
  });
});

describe('AppError', () => {
  it('expõe só código, mensagem e referência curta', () => {
    const error = new AppError('SCHED_SLOT_TAKEN', { slotId: 'interno' });
    expect(error.http).toBe(409);
    expect(error.toPublic('abcdef123456')).toEqual({
      error: 'SCHED_SLOT_TAKEN',
      message: 'Este horário acabou de ser ocupado.',
      ref: 'abcdef',
    });
  });

  it('responde TENANT_MISMATCH exatamente como NOT_FOUND (status, código e mensagem)', () => {
    const tenant = new AppError('TENANT_MISMATCH');
    const notFound = new AppError('NOT_FOUND');
    expect(tenant.http).toBe(notFound.http);
    expect(tenant.toPublic('abcdef123456')).toEqual(notFound.toPublic('abcdef123456'));
  });
});
