import nextPlugin from '@next/eslint-plugin-next';
import { defineConfig } from 'eslint/config';
import globals from 'globals';

import { createBaseConfig } from './base.mjs';

/**
 * Configuração ESLint do apps/web: a base + regras do Next.js (core web vitals).
 *
 * @param {{ tsconfigRootDir: string }} options pasta do pacote (use `import.meta.dirname`)
 * @returns a configuração flat pronta para exportar no eslint.config.mjs
 */
export function createNextConfig({ tsconfigRootDir }) {
  return defineConfig(createBaseConfig({ tsconfigRootDir }), {
    plugins: { '@next/next': nextPlugin },
    languageOptions: { globals: { ...globals.browser } },
    rules: {
      ...nextPlugin.configs.recommended.rules,
      ...nextPlugin.configs['core-web-vitals'].rules,
    },
  });
}
