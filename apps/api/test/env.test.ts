import { describe, expect, it } from 'vitest';

import { loadEnv } from '../src/config/env.js';

describe('validação de inicialização (loadEnv)', () => {
  it.each(['production', 'development', 'test'])('aceita NODE_ENV=%s', (nodeEnv) => {
    expect(loadEnv({ NODE_ENV: nodeEnv })).toMatchObject({ NODE_ENV: nodeEnv, PORT: 4000, LOG_LEVEL: 'info' });
  });

  it('não sobe sem NODE_ENV (não há valor padrão)', () => {
    expect(() => loadEnv({})).toThrow(/NODE_ENV/);
  });

  it.each(['prod', 'Production', 'PRODUCTION', ' production', 'production ', 'dev', 'staging', ''])(
    'não sobe com NODE_ENV fora dos três valores exatos: %j',
    (nodeEnv) => {
      expect(() => loadEnv({ NODE_ENV: nodeEnv })).toThrow(/NODE_ENV/);
    },
  );

  it('a mensagem de erro cita só o nome da variável, nunca o valor', () => {
    expect(() => loadEnv({ NODE_ENV: 'VALOR_SECRETO_X9', PORT: 'abc' })).toThrow(
      'Variáveis de ambiente inválidas: NODE_ENV, PORT',
    );
  });
});
