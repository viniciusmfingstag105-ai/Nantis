import { describe, expect, it } from 'vitest';

import { REDACTED, maskText, maskValue } from '../src/logging/mask.js';

describe('maskText', () => {
  it.each([
    ['+55 11 98765-4321', '***4321'],
    ['+5511987654321', '***4321'],
    ['(11) 98765-4321', '***4321'],
    ['11 3456-7890', '***7890'],
  ])('mascara telefone %s mantendo só os 4 últimos dígitos', (phone, expected) => {
    expect(maskText(`ligar para ${phone} hoje`)).toBe(`ligar para ${expected} hoje`);
  });

  it('mascara e-mail mantendo a primeira letra e o domínio', () => {
    expect(maskText('contato: maria.silva@clinica.com.br')).toBe('contato: m***@clinica.com.br');
  });

  it.each(['123.456.789-09', '12345678909'])('mascara CPF %s por inteiro', (cpf) => {
    expect(maskText(`cpf ${cpf}`)).toBe('cpf ***.***.***-**');
  });

  it('mascara tokens: Bearer, JWT e chaves de API', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJh';
    expect(maskText('Authorization: Bearer abc.def-123')).toBe(`Authorization: Bearer ${REDACTED}`);
    expect(maskText(`token ${jwt}`)).toBe(`token ${REDACTED}`);
    expect(maskText('chave sk-ant-api03-abcdefghijklmnopqrstu')).toBe(`chave ${REDACTED}`);
    expect(maskText('senha=xyz, token: abc')).toBe(`senha=${REDACTED}, token: ${REDACTED}`);
  });

  it.each([
    '2026-12-01T10:00:00.000Z',
    '550e8400-e29b-41d4-a716-446655440000',
    'pedido 12345 status 200',
    'versão 0.1.0',
    'duração 1234 ms',
  ])('não mascara dados comuns: %s', (text) => {
    expect(maskText(text)).toBe(text);
  });

  it('é idempotente', () => {
    const once = maskText('a@b.com 123.456.789-09 +55 11 98765-4321 Bearer xyz');
    expect(maskText(once)).toBe(once);
  });
});

describe('maskValue', () => {
  it('esconde campos sensíveis pelo nome, em qualquer nível', () => {
    const masked = maskValue({
      user: { email: 'a@b.com', phone: '11987654321', name: 'Ana' },
      headers: { authorization: 'Bearer x', cookie: 'sid=1' },
      apiKey: 'qualquer',
      password: 'segredo',
    });
    expect(masked).toEqual({
      user: { email: REDACTED, phone: REDACTED, name: 'Ana' },
      headers: { authorization: REDACTED, cookie: REDACTED },
      apiKey: REDACTED,
      password: REDACTED,
    });
  });

  it('mascara texto dentro de arrays e erros', () => {
    const masked = maskValue({ notes: ['falar com ana@x.com'], err: new Error('cpf 123.456.789-09 inválido') });
    expect(masked).toMatchObject({
      notes: ['falar com a***@x.com'],
      err: { type: 'Error', message: 'cpf ***.***.***-** inválido' },
    });
  });

  it('não trava com referência circular e não altera o original', () => {
    const original: Record<string, unknown> = { note: 'a@b.com' };
    original.self = original;
    expect(maskValue(original)).toEqual({ note: 'a***@b.com', self: '[Circular]' });
    expect(original.note).toBe('a@b.com');
  });
});
