import { createApp } from './app.factory.js';
import { loadEnv } from './config/env.js';
import { createLogger } from './logging/logger.js';

// Em desenvolvimento, lê o .env da raiz do monorepo (dist/main.js -> ../../../.env).
// Em produção, as variáveis vêm do cofre de segredos, nunca de arquivo.
function loadDotEnvForDev(): void {
  if (process.env.NODE_ENV === 'production') return;
  try {
    process.loadEnvFile(new URL('../../../.env', import.meta.url));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

async function bootstrap(): Promise<void> {
  loadDotEnvForDev();
  // Falha aqui (antes de subir) se NODE_ENV não for exatamente production, development ou test.
  const env = loadEnv(process.env);
  const logger = createLogger({ level: env.LOG_LEVEL, strict: env.NODE_ENV !== 'production' });
  const app = await createApp(logger);
  await app.listen(env.PORT);
  logger.info('app.started', { port: env.PORT });
}

await bootstrap();
