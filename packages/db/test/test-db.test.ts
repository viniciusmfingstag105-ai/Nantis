import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { asRole, asUser, createTestDatabase, createUser, resetDatabase } from '../src/test-db.js';
import type { TestDatabase } from '../src/test-db.js';

// Um banco por arquivo (veja vitest.config.ts).
let db: TestDatabase;

beforeAll(async () => {
  db = await createTestDatabase();
});

afterAll(async () => {
  await db.close();
});

// Verificação da Etapa 1: o banco de teste reproduz o mecanismo que o RLS do Supabase usa
// (SET LOCAL ROLE authenticated + request.jwt.claims). Se isto falhar, os testes de isolamento não valem.
describe('banco de teste: SET LOCAL ROLE aplica o RLS', () => {
  const owner = crypto.randomUUID();

  beforeAll(async () => {
    await db.exec(`
      create table public.rls_probe (id int primary key, owner uuid not null);
      alter table public.rls_probe enable row level security;
      alter table public.rls_probe force row level security;
      -- No Supabase, as default privileges de public dão tudo a anon e authenticated em tabela nova.
      revoke all on public.rls_probe from anon, authenticated;
      grant select on public.rls_probe to authenticated;
      create policy probe_owner on public.rls_probe for select to authenticated using (owner = auth.uid());
    `);
    await db.query('insert into public.rls_probe values (1, $1), (2, $2)', [owner, crypto.randomUUID()]);
  });

  afterAll(async () => {
    await db.exec('drop table public.rls_probe');
  });

  it('authenticated vê só as linhas que a política permite', async () => {
    const rows = await asUser(db, { userId: owner }, (tx) =>
      tx.query<{ id: number }>('select id from public.rls_probe'),
    );
    expect(rows).toEqual([{ id: 1 }]);
  });

  it('o papel vale só dentro da transação', async () => {
    await asUser(db, { userId: owner }, (tx) => tx.query('select 1'));
    const [{ role } = { role: '' }] = await db.query<{ role: string }>('select current_user as role');
    expect(role).not.toBe('authenticated');
  });

  it('anon não tem permissão na tabela', async () => {
    await expect(asRole(db, 'anon', (tx) => tx.query('select * from public.rls_probe'))).rejects.toThrow(
      /permission denied/,
    );
  });
});

describe('resetDatabase', () => {
  const countAll = async () => {
    const [row] = await db.query<{ companies: number; memberships: number; audit: number }>(`
      select
        (select count(*)::int from app.companies) as companies,
        (select count(*)::int from app.memberships) as memberships,
        (select count(*)::int from app.audit_log) as audit`);
    return row;
  };

  it('esvazia empresas, vínculos e auditoria', async () => {
    const user = await createUser(db);
    await asUser(db, { userId: user }, (tx) =>
      tx.query("select app.create_company('Clínica', '0af7651916cd43dd8448eb211c80319c')"),
    );
    expect(await countAll()).toMatchObject({ companies: 1, memberships: 1 });
    await resetDatabase(db);
    expect(await countAll()).toEqual({ companies: 0, memberships: 0, audit: 0 });
  });

  it('deixa a trava contra TRUNCATE da auditoria ligada', async () => {
    await resetDatabase(db);
    await expect(db.exec('truncate app.audit_log')).rejects.toThrow(/audit_log é só inserção/);
  });
});
