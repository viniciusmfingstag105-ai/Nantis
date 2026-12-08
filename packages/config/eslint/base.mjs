import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

/**
 * Configuração ESLint base de todo pacote TypeScript da Nantis.
 *
 * Regras: lint com checagem de tipos (strictTypeChecked); `any` é proibido; classes vazias só com
 * decorator (módulos do Nest). Arquivos .mjs de configuração não passam pela checagem de tipos.
 *
 * @param {{ tsconfigRootDir: string }} options pasta do pacote (use `import.meta.dirname`)
 * @returns a configuração flat pronta para exportar no eslint.config.mjs
 */
export function createBaseConfig({ tsconfigRootDir }) {
  return defineConfig(
    globalIgnores(['**/dist/**', '**/.next/**', '**/coverage/**', '**/next-env.d.ts']),
    js.configs.recommended,
    tseslint.configs.strictTypeChecked,
    {
      languageOptions: {
        globals: { ...globals.node },
        parserOptions: { projectService: true, tsconfigRootDir },
      },
      rules: {
        '@typescript-eslint/no-explicit-any': 'error',
        '@typescript-eslint/no-extraneous-class': ['error', { allowWithDecorator: true }],
        '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
        // Com emitDecoratorMetadata ligado, a regra ignora arquivos com decorators (injeção do Nest).
        '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'separate-type-imports' }],
        // Logs só pelo AppLogger (eventos fixos, campos permitidos, mascaramento). Ver AGENTS.md, regra 12.
        'no-console': 'error',
        'no-restricted-imports': [
          'error',
          {
            paths: [
              { name: 'pino', message: 'Use o AppLogger de src/logging/logger.ts; pino só dentro de src/logging.' },
            ],
            patterns: [{ group: ['pino/*'], message: 'Use o AppLogger de src/logging/logger.ts.' }],
          },
        ],
      },
    },
    {
      // Única pasta que pode falar com o pino diretamente.
      files: ['**/src/logging/**'],
      rules: { 'no-restricted-imports': 'off' },
    },
    {
      files: ['**/*.mjs', '**/*.js'],
      extends: [tseslint.configs.disableTypeChecked],
    },
    prettier,
  );
}
