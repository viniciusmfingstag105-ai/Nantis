#!/usr/bin/env node
/**
 * Cria uma migration vazia no formato do Supabase CLI: supabase/migrations/<AAAAMMDDHHMMSS>_<nome>.sql.
 *
 * Uso: pnpm --filter db migrate:new <nome_em_snake_case>
 * Regras: nunca edite uma migration já aplicada; crie uma nova (veja scripts/check-migrations.mjs).
 */
import { existsSync, writeFileSync } from 'node:fs';

const fail = (message) => {
  process.stderr.write(`${message}\n`);
  process.exit(1);
};

const name = process.argv[2] ?? '';
if (!/^[a-z0-9_]{3,60}$/.test(name)) {
  fail('Uso: pnpm --filter db migrate:new <nome_em_snake_case> (a-z, 0-9 e _, 3 a 60 caracteres)');
}
const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
const file = new URL(`../supabase/migrations/${stamp}_${name}.sql`, import.meta.url);
if (existsSync(file)) fail('Já existe uma migration com este nome e horário.');
writeFileSync(file, `-- ${name}\n-- Regras: migration aplicada nunca é editada; mudança = migration nova.\n`);
process.stdout.write(`Criada: supabase/migrations/${stamp}_${name}.sql\n`);
