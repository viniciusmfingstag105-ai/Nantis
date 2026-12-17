import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { asRole, asUser, createTestDatabase, createUser, resetDatabase } from '../src/test-db.js';
import type { TestDatabase } from '../src/test-db.js';

const TRACE = '0af7651916cd43dd8448eb211c80319c';

/** Evento no formato que o Supabase Auth envia ao custom access token hook. */
const eventFor = (userId: string, claims: Record<string, unknown> = {}) => ({
  user_id: userId,
  authentication_method: 'password',
  claims: { sub: userId, aud: 'authenticated', role: 'authenticated', email: 'pessoa@example.com', ...claims },
});

describe('app.custom_access_token_hook', () => {
  let db: TestDatabase;
  // Conexão que chama o hook. No Supabase real (CI), entra como supabase_auth_admin, como o Auth faz:
  // lá `postgres` não é membro desse papel e não pode assumi-lo. No PGlite, é a mesma conexão.
  let hookDb: TestDatabase;

  beforeAll(async () => {
    db = await createTestDatabase();
    const authUrl = process.env.TEST_AUTH_DATABASE_URL;
    hookDb = authUrl && db.kind === 'postgres' ? await createTestDatabase({ url: authUrl }) : db;
  });

  afterAll(async () => {
    if (hookDb !== db) await hookDb.close();
    await db.close();
  });

  beforeEach(async () => {
    await resetDatabase(db);
  });

  const createCompany = async (userId: string, name: string) => {
    const [row] = await asUser(db, { userId }, (tx) =>
      tx.query<{ id: string }>('select app.create_company($1, $2) as id', [name, TRACE]),
    );
    return row?.id ?? '';
  };

  // O Supabase Auth chama o hook como supabase_auth_admin.
  const runHook = async (event: Record<string, unknown>) => {
    const [row] = await asRole(hookDb, 'supabase_auth_admin', (tx) =>
      tx.query<{ result: { claims: Record<string, unknown> } }>('select app.custom_access_token_hook($1) as result', [
        JSON.stringify(event),
      ]),
    );
    return row?.result.claims ?? {};
  };

  it('coloca company_id da empresa ativa e mantém os demais claims', async () => {
    const user = await createUser(db);
    const company = await createCompany(user, 'Ativa');
    const claims = await runHook(eventFor(user));
    expect(claims).toMatchObject({ sub: user, aud: 'authenticated', role: 'authenticated', company_id: company });
  });

  it('com várias empresas, usa a marcada como ativa (is_default)', async () => {
    const user = await createUser(db);
    const first = await createCompany(user, 'Primeira');
    await createCompany(user, 'Segunda');
    expect(await runHook(eventFor(user))).toMatchObject({ company_id: first });
  });

  it('sem membership, não há company_id, mesmo que o evento traga um', async () => {
    const user = await createUser(db);
    const claims = await runHook(eventFor(user, { company_id: crypto.randomUUID() }));
    expect(claims).not.toHaveProperty('company_id');
    expect(claims).toMatchObject({ sub: user });
  });

  it('company_id que chega no evento é sempre substituído pelo do banco', async () => {
    const user = await createUser(db);
    const company = await createCompany(user, 'Real');
    const claims = await runHook(eventFor(user, { company_id: crypto.randomUUID() }));
    expect(claims.company_id).toBe(company);
  });

  it('só supabase_auth_admin executa o hook', async () => {
    const user = await createUser(db);
    const call = (role: 'anon' | 'authenticated') =>
      asRole(db, role, (tx) => tx.query('select app.custom_access_token_hook($1)', [JSON.stringify(eventFor(user))]));
    await expect(call('authenticated')).rejects.toThrow(/permission denied/);
    await expect(call('anon')).rejects.toThrow(/permission denied/);
  });

  it('supabase_auth_admin lê só memberships, e nada mais do schema app', async () => {
    const [row] = await db.query(`
      select
        has_table_privilege('supabase_auth_admin', 'app.memberships', 'SELECT') as memberships_select,
        has_table_privilege('supabase_auth_admin', 'app.memberships', 'INSERT,UPDATE,DELETE') as memberships_write,
        has_table_privilege('supabase_auth_admin', 'app.companies', 'SELECT') as companies,
        has_table_privilege('supabase_auth_admin', 'app.audit_log', 'SELECT') as audit_log`);
    expect(row).toEqual({ memberships_select: true, memberships_write: false, companies: false, audit_log: false });
  });
});
