import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';

// src/ e dist/ ficam um nível abaixo da raiz do pacote: o caminho vale nos dois.
const PACKAGE_ROOT = new URL('../', import.meta.url);
const MIGRATIONS_DIR = new URL('supabase/migrations/', PACKAGE_ROOT);
const SHIM_FILE = new URL('test/shims/supabase.sql', PACKAGE_ROOT);
const MIGRATION_NAME = /^\d{14}_[a-z0-9_]+\.sql$/;

/** O que os testes precisam para consultar o banco. */
export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}

/** Banco de teste: PGlite em memória (padrão) ou um Postgres externo (CI, imagem real do Supabase). */
export interface TestDatabase extends Queryable {
  readonly kind: 'pglite' | 'postgres';
  /** Instância PGlite, para servir o banco por socket aos testes da API. Só no modo `pglite`. */
  readonly pglite: PGlite | undefined;
  exec(sql: string): Promise<void>;
  /** Executa `fn` numa transação; desfaz se `fn` lançar. */
  transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** Claims que o teste simula como vindos de um JWT já verificado. */
export interface TestClaims {
  readonly userId: string;
  readonly companyId?: string | null;
}

/**
 * Lista as migrations em ordem de aplicação.
 *
 * @returns nomes de arquivo `AAAAMMDDHHMMSS_nome.sql`, em ordem crescente
 */
export function migrationFiles(): string[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((name) => MIGRATION_NAME.test(name))
    .sort();
}

/**
 * Cria o banco de teste com todas as migrations aplicadas.
 *
 * Regras: sem `TEST_DATABASE_URL`, sobe um PGlite em memória, aplica o shim do Supabase
 * (test/shims/supabase.sql) e as migrations. Com `TEST_DATABASE_URL` (CI), conecta no Postgres real do
 * Supabase e só aplica as migrations se o schema `app` ainda não existir.
 * Segurança: a URL vem do ambiente do teste, nunca de arquivo; o banco é descartável.
 *
 * @param options `url` substitui `TEST_DATABASE_URL`; `migrate: false` (só PGlite) para no shim, para
 *   testes que aplicam as migrations por conta própria
 * @returns o banco pronto
 */
export async function createTestDatabase(options: { url?: string; migrate?: boolean } = {}): Promise<TestDatabase> {
  const url = options.url ?? process.env.TEST_DATABASE_URL;
  const db = url ? await connectPostgres(url) : createPglite();
  if (db.kind === 'pglite') await db.exec(readFileSync(SHIM_FILE, 'utf8'));
  if (db.kind === 'pglite' && options.migrate === false) return db;
  const [schema] = await db.query<{ exists: boolean }>(`select to_regnamespace('app') is not null as exists`);
  if (db.kind === 'pglite' || !schema?.exists) {
    for (const name of migrationFiles()) await db.exec(readFileSync(new URL(name, MIGRATIONS_DIR), 'utf8'));
  }
  return db;
}

/**
 * Executa `fn` como um usuário autenticado: `SET LOCAL ROLE authenticated` e claims do JWT na transação.
 *
 * Regras: reproduz o que a API faz em cada requisição (TenantDb) e o que o PostgREST faz.
 *
 * @param db banco de teste
 * @param claims `sub` e `company_id` simulados
 * @param fn consultas a executar como o usuário
 * @returns o retorno de `fn`
 */
export function asUser<T>(db: TestDatabase, claims: TestClaims, fn: (tx: Queryable) => Promise<T>): Promise<T> {
  const jwt = {
    sub: claims.userId,
    role: 'authenticated',
    ...(claims.companyId ? { company_id: claims.companyId } : {}),
  };
  return asRole(db, 'authenticated', fn, jwt);
}

/**
 * Executa `fn` com outro papel do banco (`SET LOCAL ROLE`), opcionalmente com claims.
 *
 * @param db banco de teste
 * @param role papel a assumir (ex.: `anon`, `nantis_definer` para fixtures)
 * @param fn consultas a executar
 * @param jwt claims a expor em `request.jwt.claims`
 * @returns o retorno de `fn`
 */
export function asRole<T>(
  db: TestDatabase,
  role: 'anon' | 'authenticated' | 'nantis_definer' | 'supabase_auth_admin',
  fn: (tx: Queryable) => Promise<T>,
  jwt?: Record<string, unknown>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.query(`select set_config('role', $1, true)`, [role]);
    if (jwt) await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(jwt)]);
    return fn(tx);
  });
}

/**
 * Cria um usuário em auth.users (o que o Supabase Auth faz no cadastro).
 *
 * @param db banco de teste
 * @returns o id do usuário
 */
export async function createUser(db: TestDatabase): Promise<string> {
  const id = crypto.randomUUID();
  await db.query('insert into auth.users (id) values ($1)', [id]);
  return id;
}

/**
 * Esvazia as tabelas do schema `app`, para cada teste começar do zero reaproveitando o mesmo banco.
 *
 * Regras: subir um PGlite custa ~320 MB e segundos; um por arquivo, limpo entre os testes, mantém a
 * suíte estável numa máquina de 8 GB. A trava contra TRUNCATE de `audit_log` fica desligada só dentro
 * da transação e volta ligada mesmo se algo falhar (rollback). `auth.users` fica: os ids são aleatórios
 * e, no Supabase real, limpar o schema `auth` exige privilégios que o teste não deve ter.
 * Segurança: só para bancos de teste; nunca é chamada pela API.
 *
 * @param db banco de teste
 */
export async function resetDatabase(db: TestDatabase): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.query('alter table app.audit_log disable trigger audit_log_reject_truncate');
    await tx.query('truncate app.audit_log, app.memberships, app.companies');
    await tx.query('alter table app.audit_log enable trigger audit_log_reject_truncate');
  });
}

function createPglite(): TestDatabase {
  const pglite = new PGlite();
  return {
    kind: 'pglite',
    pglite,
    query: async <T>(sql: string, params?: unknown[]) => (await pglite.query<T>(sql, params)).rows,
    exec: async (sql) => {
      await pglite.exec(sql);
    },
    transaction: (fn) =>
      pglite.transaction((tx) =>
        fn({ query: async <T>(sql: string, params?: unknown[]) => (await tx.query<T>(sql, params)).rows }),
      ),
    close: () => pglite.close(),
  };
}

async function connectPostgres(url: string): Promise<TestDatabase> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  const query = async <T>(sql: string, params?: unknown[]): Promise<T[]> =>
    (await client.query(sql, params)).rows as T[];
  return {
    kind: 'postgres',
    pglite: undefined,
    query,
    exec: async (sql) => {
      await client.query(sql);
    },
    transaction: async (fn) => {
      await client.query('begin');
      try {
        const result = await fn({ query });
        await client.query('commit');
        return result;
      } catch (error) {
        await client.query('rollback');
        throw error;
      }
    },
    close: () => client.end(),
  };
}

/**
 * Lê o SQL de uma migration.
 *
 * @param name nome do arquivo, como em `migrationFiles()`
 * @returns o conteúdo do arquivo
 */
export function migrationSql(name: string): string {
  return readFileSync(new URL(name, MIGRATIONS_DIR), 'utf8');
}

/** Caminho absoluto da pasta de migrations (para scripts e testes). */
export const MIGRATIONS_PATH = fileURLToPath(MIGRATIONS_DIR);
