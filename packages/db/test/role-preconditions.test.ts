import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTestDatabase, migrationFiles, migrationSql } from '../src/test-db.js';
import type { TestDatabase } from '../src/test-db.js';

// Ajuste D: a migration de tenancy só aceita nantis_definer/nantis_api preexistentes se forem iguais
// aos que ela criaria. Cada caso roda numa transação desfeita no fim (papéis são transacionais), para
// usar um único PGlite. Só no PGlite: no Postgres do CI os papéis já existem.
describe.runIf(!process.env.TEST_DATABASE_URL)('ajuste D: papéis preexistentes na migration de tenancy', () => {
  let db: TestDatabase;
  const tenancy = migrationFiles().find((name) => name.endsWith('_tenancy.sql')) ?? '';
  const earlier = migrationFiles().filter((name) => name < tenancy);

  beforeAll(async () => {
    db = await createTestDatabase({ migrate: false });
    for (const name of earlier) await db.exec(migrationSql(name));
  });

  afterAll(async () => {
    await db.close();
  });

  const apiMemberships = () =>
    db.query(`
      select m.roleid::regrole::text as role, m.inherit_option, m.set_option, m.admin_option
      from pg_auth_members m where m.member = 'nantis_api'::regrole`);

  /** Cria o cenário, aplica a migration e devolve os vínculos de nantis_api; desfaz tudo no fim. */
  const migrateWith = async (setup: string) => {
    await db.exec('begin');
    try {
      if (setup) await db.exec(setup);
      await db.exec(migrationSql(tenancy));
      return await apiMemberships();
    } finally {
      await db.exec('rollback');
    }
  };

  const ONLY_AUTHENTICATED = [{ role: 'authenticated', inherit_option: false, set_option: true, admin_option: false }];

  it('sem papéis preexistentes: nantis_api só pode SET ROLE authenticated, sem herdar', async () => {
    expect(tenancy).not.toBe('');
    expect(await migrateWith('')).toEqual(ONLY_AUTHENTICATED);
  });

  it('papéis preexistentes iguais aos da migration são aceitos', async () => {
    const setup = 'create role nantis_definer nologin noinherit; create role nantis_api login noinherit;';
    expect(await migrateWith(setup)).toEqual(ONLY_AUTHENTICATED);
  });

  it.each([
    ['nantis_definer com LOGIN', 'create role nantis_definer login noinherit', /nantis_definer: LOGIN/],
    ['nantis_definer com INHERIT', 'create role nantis_definer nologin inherit', /nantis_definer: INHERIT/],
    ['nantis_api sem LOGIN', 'create role nantis_api nologin noinherit', /nantis_api: NOLOGIN/],
    ['nantis_api com BYPASSRLS', 'create role nantis_api login noinherit bypassrls', /nantis_api: BYPASSRLS/],
    ['nantis_api com CREATEROLE', 'create role nantis_api login noinherit createrole', /nantis_api: CREATEROLE/],
    [
      'nantis_api membro de service_role',
      'create role nantis_api login noinherit; grant service_role to nantis_api',
      /nantis_api: membro de service_role/,
    ],
    [
      'nantis_api herdando authenticated',
      'create role nantis_api login noinherit; grant authenticated to nantis_api with inherit true',
      /nantis_api: membro de authenticated/,
    ],
    [
      'nantis_api com ADMIN em authenticated',
      'create role nantis_api login noinherit; grant authenticated to nantis_api with admin true, inherit false',
      /nantis_api: membro de authenticated/,
    ],
    [
      'nantis_definer membro de supabase_auth_admin',
      'create role nantis_definer nologin noinherit; grant supabase_auth_admin to nantis_definer',
      /nantis_definer: membro de supabase_auth_admin/,
    ],
    [
      'nantis_definer concedido a anon',
      'create role nantis_definer nologin noinherit; grant nantis_definer to anon',
      /nantis_definer: concedido a anon/,
    ],
  ])('%s: a migration falha', async (_case, setup, message) => {
    await expect(migrateWith(setup)).rejects.toThrow(message);
  });
});
