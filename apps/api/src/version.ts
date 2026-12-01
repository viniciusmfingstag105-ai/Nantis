import { readFileSync } from 'node:fs';

import { z } from 'zod';

// src/version.ts e dist/version.js ficam no mesmo nível: ../package.json é o do apps/api nos dois casos.
const packageJson = z
  .object({ version: z.string().min(1) })
  .parse(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')));

/** Versão da API publicada no /health, lida do package.json do apps/api. */
export const APP_VERSION = packageJson.version;
