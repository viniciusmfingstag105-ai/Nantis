#!/usr/bin/env node
/**
 * Encontra marcas de atenção no código (TODO, FIXME, HACK, SECURITY, PERF).
 *
 * Uso:
 *   node scripts/markers.mjs check   -> falha (exit 1) se TODO/FIXME/HACK não tiver issue: TODO(NAN-123)
 *   node scripts/markers.mjs report  -> gera docs/markers-report.md agrupado por tipo
 *
 * Regras: SECURITY: e PERF: não exigem issue, mas aparecem no relatório.
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = process.cwd();
const IGNORE = new Set(['node_modules', '.git', '.next', 'dist', 'build', 'coverage', '.turbo']);
// Só arquivos de código: docs e templates citam as tags como exemplo.
const EXT = /\.(ts|tsx|js|mjs|cjs|sql)$/;
const TAG = /\b(TODO|FIXME|HACK|SECURITY|PERF)\b(\((NAN-\d+)\))?:?\s*(.*)/;
const NEEDS_ISSUE = new Set(['TODO', 'FIXME', 'HACK']);
const SELF = new Set(['scripts/markers.mjs', 'AGENTS.md', 'docs/markers-report.md']);

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (IGNORE.has(name)) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (EXT.test(name)) out.push(full);
  }
  return out;
}

const found = [];
for (const file of walk(ROOT)) {
  const rel = relative(ROOT, file).replaceAll('\\', '/');
  if (SELF.has(rel)) continue;
  readFileSync(file, 'utf8')
    .split('\n')
    .forEach((line, i) => {
      const m = line.match(TAG);
      if (m) found.push({ tag: m[1], issue: m[3] ?? null, text: m[4].trim(), file: rel, line: i + 1 });
    });
}

const mode = process.argv[2] ?? 'check';

if (mode === 'check') {
  const bad = found.filter((f) => NEEDS_ISSUE.has(f.tag) && !f.issue);
  if (bad.length) {
    console.error(`\n${bad.length} marca(s) sem número de issue (use TAG(NAN-123)):\n`);
    for (const b of bad) console.error(`  ${b.file}:${b.line}  ${b.tag}  ${b.text}`);
    process.exit(1);
  }
  console.log(`OK: ${found.length} marca(s), todas válidas.`);
} else if (mode === 'report') {
  const order = ['SECURITY', 'FIXME', 'HACK', 'PERF', 'TODO'];
  let md = `# Relatório de marcas\n\nGerado em ${new Date().toISOString().slice(0, 10)}. Total: ${found.length}.\n`;
  for (const tag of order) {
    const items = found.filter((f) => f.tag === tag);
    if (!items.length) continue;
    md += `\n## ${tag} (${items.length})\n\n| Arquivo | Issue | Nota |\n| --- | --- | --- |\n`;
    for (const it of items)
      md += `| \`${it.file}:${it.line}\` | ${it.issue ?? '—'} | ${it.text.replaceAll('|', '\\|')} |\n`;
  }
  writeFileSync(join(ROOT, 'docs/markers-report.md'), md);
  console.log(`Relatório salvo em docs/markers-report.md (${found.length} marcas).`);
} else {
  console.error('Uso: node scripts/markers.mjs [check|report]');
  process.exit(2);
}
