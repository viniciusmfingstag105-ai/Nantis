import { z } from 'zod';

const envSchema = z.object({
  // Obrigatório e exato, sem padrão: o modo estrito do logger e o carregamento do .env dependem dele.
  // Um valor errado em produção (ex.: "prod", "Production") faria o logger lançar erro nos handlers.
  NODE_ENV: z.enum(['production', 'development', 'test']),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
});

export type Env = z.infer<typeof envSchema>;

/**
 * Valida as variáveis de ambiente que a API usa e aplica os padrões.
 *
 * Regras: só lê as variáveis declaradas no esquema; as demais são ignoradas. `NODE_ENV` é
 * obrigatório e precisa ser exatamente `production`, `development` ou `test`; fora disso, a API não sobe.
 * Segurança: a mensagem de erro lista só os nomes das variáveis inválidas, nunca os valores.
 *
 * @param source normalmente `process.env`
 * @returns as variáveis tipadas
 * @throws Error quando alguma variável está fora do formato (a API não sobe)
 */
export function loadEnv(source: NodeJS.ProcessEnv): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const keys = parsed.error.issues.map((issue) => issue.path.join('.')).join(', ');
    throw new Error(`Variáveis de ambiente inválidas: ${keys}`);
  }
  return parsed.data;
}
