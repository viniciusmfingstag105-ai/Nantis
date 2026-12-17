#!/usr/bin/env node
/**
 * Garante que migrations já existentes nunca mudam (regra da Etapa 1, ADR-0003).
 *
 * Uso: node scripts/check-migrations.mjs [ref-base]   (padrão: MIGRATIONS_BASE_REF ou, fora do CI, origin/main)
 * Regras:
 *   - Toda migration em packages/db/supabase/migrations segue AAAAMMDDHHMMSS_nome.sql.
 *   - Comparado à base (merge-base com HEAD, incluindo mudanças não commitadas), nenhuma migration
 *     existente pode ser alterada, apagada ou renomeada. Mudança = migration nova.
 *   - Migration nova precisa vir depois (em ordem) de todas as que já existem na base.
 * Push (MIGRATIONS_DIRECT_BASE=true, no CI em push para a main): a base é o before do push, comparada
 * direto, sem merge-base, e precisa ser ancestral do HEAD. Force push ou histórico divergente falha;
 * senão a comparação recuaria ao ancestral comum e uma migration posterior a ele poderia ser reescrita.
 * Sem a ref de base: localmente (ex.: clone raso) só avisa; no CI (CI=true) falha, porque passar sem
 * comparar seria aprovar sem verificar. No CI a base vem sempre de MIGRATIONS_BASE_REF (ci.yml).
 */
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';

const DIR = 'packages/db/supabase/migrations';
const NAME = /^\d{14}_[a-z0-9_]+\.sql$/;
const inCi = process.env.CI === 'true';
const base = process.argv[2] || process.env.MIGRATIONS_BASE_REF || (inCi ? '' : 'origin/main');
const directBase = process.env.MIGRATIONS_DIRECT_BASE === 'true';
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const lines = (text) => text.split('\n').filter(Boolean);
const errors = [];

const current = readdirSync(DIR).filter((name) => name.endsWith('.sql'));
for (const name of current) {
  if (!NAME.test(name)) errors.push(`${name}: nome fora do formato AAAAMMDDHHMMSS_nome.sql`);
}

const isAncestor = (ref) => {
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', ref, 'HEAD'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

let mergeBase = '';
try {
  if (base) mergeBase = git('merge-base', base, 'HEAD');
} catch {
  mergeBase = '';
}
if (mergeBase && directBase) {
  if (isAncestor(base)) {
    mergeBase = git('rev-parse', '--verify', `${base}^{commit}`);
  } else {
    errors.push(
      `base "${base}" não é ancestral do HEAD (force push ou histórico divergente): imutabilidade não garantida`,
    );
    mergeBase = '';
  }
} else if (!mergeBase) {
  const reason = base ? `ref de base "${base}" não encontrada` : 'MIGRATIONS_BASE_REF não definida';
  if (inCi) errors.push(`${reason}: no CI a imutabilidade tem de ser verificada`);
  else process.stdout.write(`check-migrations: ${reason}; imutabilidade não verificada.\n`);
}

if (mergeBase) {
  // Migrations da base; pasta ausente na base = nenhuma.
  let baseFiles = [];
  try {
    baseFiles = lines(git('ls-tree', '--name-only', `${mergeBase}:${DIR}`));
  } catch {
    baseFiles = [];
  }
  // Alteradas ou apagadas (rastreadas pelo git, commitadas ou não).
  for (const line of lines(git('diff', '--name-status', '--no-renames', mergeBase, '--', DIR))) {
    const [status, path] = line.split('\t');
    if (status !== 'A') {
      errors.push(`${path}: migration existente ${status === 'D' ? 'apagada' : 'alterada'} (crie uma nova)`);
    }
  }
  // Novas = as da pasta (inclusive não rastreadas) que não existem na base.
  const latestBase =
    baseFiles
      .filter((name) => NAME.test(name))
      .sort()
      .at(-1) ?? '';
  for (const name of current.filter((file) => !baseFiles.includes(file))) {
    if (name <= latestBase) errors.push(`${name}: migration nova precisa vir depois de ${latestBase}`);
  }
}

if (errors.length > 0) {
  process.stderr.write(
    `check-migrations: ${errors.length} problema(s):\n${errors.map((e) => `  - ${e}`).join('\n')}\n`,
  );
  process.exit(1);
}
process.stdout.write(`check-migrations: OK (${current.length} migration(s)${mergeBase ? `, base ${base}` : ''}).\n`);
