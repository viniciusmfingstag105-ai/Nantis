import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { asRole, asUser, createTestDatabase } from '../src/test-db.js';
import type { TestDatabase } from '../src/test-db.js';

// Verificação da Etapa 1: o banco de teste reproduz o mecanismo que o RLS do Supabase usa
// (SET LOCAL ROLE authenticated + request.jwt.claims). Se isto falhar, os testes de isolamento não valem.
describe('banco de teste: SET LOCAL ROLE aplica o RLS', () => {
  let db: TestDatabase;
  const owner = crypto.randomUUID();

  beforeAll(async () => {
    db = await createTestDatabase();
    await db.exec(`
      create table public.rls_probe (id int primary key, owner uuid not null);
      alter table public.rls_probe enable row level security;
      alter table public.rls_probe force row level security;
      grant select on public.rls_probe to authenticated;
      create policy probe_owner on public.rls_probe for select to authenticated using (owner = auth.uid());
    `);
    await db.query('insert into public.rls_probe values (1, $1), (2, $2)', [owner, crypto.randomUUID()]);
  });

  afterAll(async () => {
    await db.exec('drop table public.rls_probe');
    await db.close();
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
