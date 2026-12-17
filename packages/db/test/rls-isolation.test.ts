import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { asRole, asUser, createTestDatabase, createUser, resetDatabase } from '../src/test-db.js';
import type { Queryable, TestDatabase } from '../src/test-db.js';

// Teste de isolamento entre empresas no banco (bloqueante no CI). Roda no PGlite (local) e contra o
// Postgres real do Supabase (CI, TEST_DATABASE_URL). Fixtures não dependem de superusuário: empresas
// nascem por app.create_company e vínculos extras entram como nantis_definer.

const TRACE = '0af7651916cd43dd8448eb211c80319c';

type Role = 'owner' | 'admin' | 'staff';

// Um banco por arquivo, esvaziado antes de cada teste (veja vitest.config.ts).
let db: TestDatabase;

beforeAll(async () => {
  db = await createTestDatabase();
});

afterAll(async () => {
  await db.close();
});

describe('isolamento entre empresas (RLS)', () => {
  // Empresa A: owner, admin e staff. Empresa B: owner. Sem vínculo: outsider.
  let companyA: string;
  let companyB: string;
  let ownerA: string;
  let adminA: string;
  let staffA: string;
  let ownerB: string;
  let outsider: string;

  const createCompany = async (userId: string, name: string): Promise<string> => {
    const [row] = await asUser(db, { userId }, (tx) =>
      tx.query<{ id: string }>('select app.create_company($1, $2) as id', [name, TRACE]),
    );
    if (!row) throw new Error('empresa não criada');
    return row.id;
  };

  const addMember = (companyId: string, userId: string, role: Role) =>
    asRole(db, 'nantis_definer', (tx) =>
      tx.query('insert into app.memberships (company_id, user_id, role) values ($1, $2, $3)', [
        companyId,
        userId,
        role,
      ]),
    );

  const as = <T>(userId: string, companyId: string | null, fn: (tx: Queryable) => Promise<T>) =>
    asUser(db, { userId, companyId }, fn);

  const count = async (tx: Queryable, sql: string, params: unknown[] = []) => {
    const [row] = await tx.query<{ n: number }>(`select count(*)::int as n from (${sql}) s`, params);
    return row?.n ?? -1;
  };

  const nameOf = (userId: string, companyId: string) =>
    as(userId, companyId, async (tx) => {
      const [row] = await tx.query<{ name: string }>('select name from app.companies where id = $1', [companyId]);
      return row?.name;
    });

  // Cada teste parte das mesmas fixtures, sem depender do que o anterior alterou.
  beforeEach(async () => {
    await resetDatabase(db);
    [ownerA, adminA, staffA, ownerB, outsider] = (await Promise.all(
      Array.from({ length: 5 }, () => createUser(db)),
    )) as [string, string, string, string, string];
    companyA = await createCompany(ownerA, 'Clínica A');
    companyB = await createCompany(ownerB, 'Clínica B');
    await addMember(companyA, adminA, 'admin');
    await addMember(companyA, staffA, 'staff');
  });

  describe('ajuste A: funções security definer sem recursão nem negação total', () => {
    it('membro enxerga a própria empresa e os vínculos dela', async () => {
      await as(staffA, companyA, async (tx) => {
        expect(await tx.query('select name from app.companies')).toEqual([{ name: 'Clínica A' }]);
        expect(await count(tx, 'select 1 from app.memberships')).toBe(3);
        expect(await tx.query('select app.current_company_id() as id')).toEqual([{ id: companyA }]);
        expect(await tx.query('select app.current_member_role()::text as role')).toEqual([{ role: 'staff' }]);
      });
    });

    it('sem membership não enxerga nada, mesmo com o claim da empresa', async () => {
      await as(outsider, companyA, async (tx) => {
        expect(await count(tx, 'select 1 from app.companies')).toBe(0);
        expect(await count(tx, 'select 1 from app.memberships')).toBe(0);
        expect(await tx.query('select app.current_company_id() as id')).toEqual([{ id: null }]);
      });
    });

    it('sem claim de empresa não enxerga nada', async () => {
      await as(ownerA, null, async (tx) => {
        expect(await count(tx, 'select 1 from app.companies')).toBe(0);
        expect(await count(tx, 'select 1 from app.memberships')).toBe(0);
      });
    });

    it('as funções security definer pertencem a nantis_definer, sem BYPASSRLS', async () => {
      const rows = await db.query<{ fn: string; owner: string; bypass: boolean; definer: boolean }>(`
        select p.proname as fn, r.rolname as owner, r.rolbypassrls as bypass, p.prosecdef as definer
        from pg_proc p join pg_roles r on r.oid = p.proowner
        where p.pronamespace = 'app'::regnamespace and p.prosecdef
        order by p.proname`);
      expect(rows.map((r) => r.fn)).toEqual([
        'create_company',
        'current_company_id',
        'current_member_role',
        'write_audit',
      ]);
      for (const row of rows) expect(row).toMatchObject({ owner: 'nantis_definer', bypass: false });
    });
  });

  describe('usuário da empresa A não lê, não altera e não apaga nada da empresa B', () => {
    it('não lê B: nem pelo id, nem trocando o claim para B', async () => {
      await as(ownerA, companyA, async (tx) => {
        expect(await count(tx, 'select 1 from app.companies where id = $1', [companyB])).toBe(0);
        expect(await count(tx, 'select 1 from app.memberships where company_id = $1', [companyB])).toBe(0);
        expect(await count(tx, 'select 1 from app.audit_log where company_id = $1', [companyB])).toBe(0);
      });
      await as(ownerA, companyB, async (tx) => {
        expect(await count(tx, 'select 1 from app.companies')).toBe(0);
        expect(await count(tx, 'select 1 from app.memberships')).toBe(0);
        expect(await count(tx, 'select 1 from app.audit_log')).toBe(0);
      });
    });

    it('não altera B', async () => {
      const updated = await as(ownerA, companyA, (tx) =>
        tx.query("update app.companies set name = 'Invadida' where id = $1 returning id", [companyB]),
      );
      const viaClaim = await as(ownerA, companyB, (tx) =>
        tx.query("update app.companies set name = 'Invadida' returning id"),
      );
      expect(updated).toEqual([]);
      expect(viaClaim).toEqual([]);
      expect(await nameOf(ownerB, companyB)).toBe('Clínica B');
    });

    it('não apaga vínculos de B', async () => {
      const deleted = await as(ownerA, companyA, (tx) =>
        tx.query('delete from app.memberships where company_id = $1 returning id', [companyB]),
      );
      expect(deleted).toEqual([]);
      expect(await as(ownerB, companyB, (tx) => count(tx, 'select 1 from app.memberships'))).toBe(1);
    });

    it('não grava auditoria em B', async () => {
      await expect(
        as(ownerA, companyB, (tx) =>
          tx.query("select app.write_audit('company.updated', 'company', $1, $2)", [companyB, TRACE]),
        ),
      ).rejects.toThrow(/sem empresa atual/);
    });

    it('não insere empresa nem vínculo diretamente (só pelas funções)', async () => {
      await expect(
        as(ownerA, companyA, (tx) => tx.query("insert into app.companies (name) values ('Direta')")),
      ).rejects.toThrow(/permission denied/);
      await expect(
        as(ownerA, companyA, (tx) =>
          tx.query("insert into app.memberships (company_id, user_id, role) values ($1, $2, 'owner')", [
            companyB,
            ownerA,
          ]),
        ),
      ).rejects.toThrow(/permission denied/);
    });
  });

  // Matriz completa: toda operação em toda tabela, contra a outra empresa, com claim próprio e forjado,
  // por membro removido e por anon. `rls` = a operação é permitida pela ACL e a política filtra
  // (0 linhas); `acl` = nem a ACL permite (permission denied), inclusive na própria empresa.
  describe('matriz SELECT/INSERT/UPDATE/DELETE × companies/memberships/audit_log', () => {
    type Op = 'select' | 'insert' | 'update' | 'delete';
    type Table = 'companies' | 'memberships' | 'audit_log';
    type Expected = 'rls' | 'acl';

    // Toda consulta recebe a empresa-alvo em $1.
    const SQL: Record<Table, Record<Op, string>> = {
      companies: {
        select: 'select id from app.companies where id = $1',
        insert: "insert into app.companies (name) select 'Invadida' where $1::uuid is not null returning id",
        update: "update app.companies set name = 'Invadida' where id = $1 returning id",
        delete: 'delete from app.companies where id = $1 returning id',
      },
      memberships: {
        select: 'select id from app.memberships where company_id = $1',
        insert: "insert into app.memberships (company_id, user_id, role) values ($1, auth.uid(), 'owner') returning id",
        update: "update app.memberships set role = 'owner' where company_id = $1 returning id",
        delete: "delete from app.memberships where company_id = $1 and role <> 'owner' returning id",
      },
      audit_log: {
        select: 'select id from app.audit_log where company_id = $1',
        insert: `insert into app.audit_log (company_id, actor_user_id, action, target_type, target_id, trace_id)
                 values ($1, auth.uid(), 'company.updated', 'company', $1, '${TRACE}') returning id`,
        update: "update app.audit_log set action = 'company.updated' where company_id = $1 returning id",
        delete: 'delete from app.audit_log where company_id = $1 returning id',
      },
    };

    const EXPECTED: Record<Table, Record<Op, Expected>> = {
      companies: { select: 'rls', insert: 'acl', update: 'rls', delete: 'acl' },
      memberships: { select: 'rls', insert: 'acl', update: 'acl', delete: 'rls' },
      audit_log: { select: 'rls', insert: 'acl', update: 'acl', delete: 'acl' },
    };

    const CASES = (Object.keys(SQL) as Table[]).flatMap((table) =>
      (Object.keys(SQL[table]) as Op[]).map((op) => ({ table, op, expected: EXPECTED[table][op] })),
    );
    const RLS_CASES = CASES.filter((c) => c.expected === 'rls');
    const ACL_CASES = CASES.filter((c) => c.expected === 'acl');

    let staffB: string;

    // B ganha um staff, para que DELETE em memberships tenha uma linha que o owner poderia apagar.
    beforeEach(async () => {
      staffB = await createUser(db);
      await addMember(companyB, staffB, 'staff');
    });

    // Retrato de B visto pelo próprio owner (sem depender de superusuário, que o Supabase não tem).
    const snapshotB = () =>
      as(ownerB, companyB, async (tx) => ({
        companies: await tx.query('select id, name, updated_at from app.companies order by id'),
        memberships: await tx.query('select id, user_id, role, is_default from app.memberships order by id'),
        audit: await count(tx, 'select 1 from app.audit_log'),
      }));

    it.each(RLS_CASES)('controle: $op em $table funciona na própria empresa (owner de A)', async ({ table, op }) => {
      const rows = await as(ownerA, companyA, (tx) => tx.query(SQL[table][op], [companyA]));
      expect(rows.length).toBeGreaterThan(0);
    });

    it.each(RLS_CASES)('$op em $table de B, com claim de A: 0 linhas, B intacta', async ({ table, op }) => {
      const before = await snapshotB();
      expect(await as(ownerA, companyA, (tx) => tx.query(SQL[table][op], [companyB]))).toEqual([]);
      expect(await snapshotB()).toEqual(before);
    });

    it.each(RLS_CASES)('$op em $table de B, com claim forjado de B: 0 linhas, B intacta', async ({ table, op }) => {
      const before = await snapshotB();
      expect(await as(ownerA, companyB, (tx) => tx.query(SQL[table][op], [companyB]))).toEqual([]);
      expect(await snapshotB()).toEqual(before);
    });

    it.each(ACL_CASES)('$op em $table: negado pela ACL, até na própria empresa', async ({ table, op }) => {
      await expect(as(ownerA, companyA, (tx) => tx.query(SQL[table][op], [companyA]))).rejects.toThrow(
        /permission denied/,
      );
      await expect(as(ownerA, companyB, (tx) => tx.query(SQL[table][op], [companyB]))).rejects.toThrow(
        /permission denied/,
      );
    });

    // Controle positivo sem efeito: roda a operação e desfaz, para não gastar as linhas do caso real.
    const ROLLBACK = new Error('rollback do controle');
    const dryRun = async (userId: string, companyId: string, sql: string, params: unknown[]) => {
      let rows: unknown[] = [];
      await as(userId, companyId, async (tx) => {
        rows = await tx.query(sql, params);
        throw ROLLBACK;
      }).catch((error: unknown) => {
        if (error !== ROLLBACK) throw error;
      });
      return rows;
    };

    // Membro de A e de B: o claim ativo decide, em todas as operações filtradas pelo RLS (SELECT nas três
    // tabelas, UPDATE da empresa, DELETE de vínculo). Owner nas duas, para todas valerem em B.
    it.each(RLS_CASES)(
      '$op em $table de B: membro de A e B com claim ativo de A não alcança; com claim de B, alcança',
      async ({ table, op }) => {
        const dual = await createUser(db);
        await addMember(companyA, dual, 'owner');
        await addMember(companyB, dual, 'owner');
        const before = await snapshotB();
        expect(await as(dual, companyA, (tx) => tx.query(SQL[table][op], [companyB]))).toEqual([]);
        expect(await snapshotB()).toEqual(before);
        expect((await dryRun(dual, companyB, SQL[table][op], [companyB])).length).toBeGreaterThan(0);
      },
    );

    // Papéis diferentes em cada empresa: o papel é o da empresa do claim, nunca o maior entre elas.
    it('owner em A e staff em B: com claim de B, vale staff (não altera B nem apaga vínculos de B)', async () => {
      const mixed = await createUser(db);
      await addMember(companyA, mixed, 'owner');
      await addMember(companyB, mixed, 'staff');
      const roleWith = (companyId: string) =>
        as(mixed, companyId, async (tx) => {
          const [row] = await tx.query<{ role: string }>('select app.current_member_role()::text as role');
          return row?.role;
        });
      expect(await roleWith(companyA)).toBe('owner');
      expect(await roleWith(companyB)).toBe('staff');
      // Controle: em A, como owner, alcança.
      expect(await dryRun(mixed, companyA, SQL.companies.update, [companyA])).toHaveLength(1);
      expect((await dryRun(mixed, companyA, SQL.memberships.delete, [companyA])).length).toBeGreaterThan(0);
      const before = await snapshotB();
      expect(await as(mixed, companyB, (tx) => tx.query(SQL.companies.update, [companyB]))).toEqual([]);
      expect(await as(mixed, companyB, (tx) => tx.query(SQL.memberships.delete, [companyB]))).toEqual([]);
      expect(await snapshotB()).toEqual(before);
    });

    // Removido: owner no DELETE de vínculos (só o owner apagaria; com admin o zero não provaria nada),
    // admin no resto. Nenhuma política remove um owner, então o teste remove pela conexão do teste e
    // exige que a linha tenha mesmo saído.
    it.each(RLS_CASES)(
      '$op em $table: membro removido, com o claim antigo, não alcança nada',
      async ({ table, op }) => {
        const role: Role = op === 'delete' ? 'owner' : 'admin';
        const removed = await createUser(db);
        await addMember(companyA, removed, role);
        expect((await dryRun(removed, companyA, SQL[table][op], [companyA])).length).toBeGreaterThan(0);
        const gone = await db.query('delete from app.memberships where user_id = $1 returning id', [removed]);
        expect(gone).toHaveLength(1);
        expect(await as(removed, companyA, (tx) => tx.query(SQL[table][op], [companyA]))).toEqual([]);
      },
    );

    it.each(CASES)('$op em $table: anon é negado', async ({ table, op }) => {
      await expect(asRole(db, 'anon', (tx) => tx.query(SQL[table][op], [companyA]))).rejects.toThrow(
        /permission denied/,
      );
    });
  });

  describe('papéis dentro da empresa', () => {
    it('staff não altera a empresa; admin altera', async () => {
      const byStaff = await as(staffA, companyA, (tx) =>
        tx.query("update app.companies set name = 'Pelo staff' returning id"),
      );
      expect(byStaff).toEqual([]);
      const byAdmin = await as(adminA, companyA, (tx) =>
        tx.query("update app.companies set name = 'Clínica A2' returning id"),
      );
      expect(byAdmin).toEqual([{ id: companyA }]);
    });

    it('só o owner remove vínculos, e nunca o de um owner', async () => {
      const temp = await createUser(db);
      await addMember(companyA, temp, 'staff');
      expect(
        await as(adminA, companyA, (tx) =>
          tx.query('delete from app.memberships where user_id = $1 returning id', [temp]),
        ),
      ).toEqual([]);
      expect(
        await as(ownerA, companyA, (tx) =>
          tx.query('delete from app.memberships where user_id = $1 returning id', [ownerA]),
        ),
      ).toEqual([]);
      const removed = await as(ownerA, companyA, (tx) =>
        tx.query('delete from app.memberships where user_id = $1 returning id', [temp]),
      );
      expect(removed).toHaveLength(1);
    });

    it('membro removido perde o acesso na hora, mesmo com o claim antigo', async () => {
      const temp = await createUser(db);
      await addMember(companyA, temp, 'staff');
      expect(await as(temp, companyA, (tx) => count(tx, 'select 1 from app.companies'))).toBe(1);
      await as(ownerA, companyA, (tx) => tx.query('delete from app.memberships where user_id = $1', [temp]));
      expect(await as(temp, companyA, (tx) => count(tx, 'select 1 from app.companies'))).toBe(0);
    });
  });

  describe('ajuste B: auditoria só por app.write_audit', () => {
    it('authenticated não insere em audit_log diretamente', async () => {
      await expect(
        as(ownerA, companyA, (tx) =>
          tx.query(
            "insert into app.audit_log (company_id, actor_user_id, action, target_type, target_id, trace_id) values ($1, $2, 'company.updated', 'company', $1, $3)",
            [companyA, ownerA, TRACE],
          ),
        ),
      ).rejects.toThrow(/permission denied/);
    });

    it('write_audit grava com o ator do JWT e a empresa validada pela membership', async () => {
      await as(adminA, companyA, (tx) =>
        tx.query("select app.write_audit('company.updated', 'company', $1, $2)", [companyA, TRACE]),
      );
      const rows = await as(ownerA, companyA, (tx) =>
        tx.query<{ actor: string; company: string }>(
          "select actor_user_id as actor, company_id as company from app.audit_log where action = 'company.updated'",
        ),
      );
      expect(rows).toContainEqual({ actor: adminA, company: companyA });
    });

    it('sem membership, write_audit falha', async () => {
      await expect(
        as(outsider, companyA, (tx) =>
          tx.query("select app.write_audit('company.updated', 'company', $1, $2)", [companyA, TRACE]),
        ),
      ).rejects.toThrow(/sem empresa atual/);
    });

    it('auditoria não é alterada nem apagada', async () => {
      await expect(
        as(ownerA, companyA, (tx) => tx.query("update app.audit_log set action = 'company.created'")),
      ).rejects.toThrow(/permission denied/);
      await expect(as(ownerA, companyA, (tx) => tx.query('delete from app.audit_log'))).rejects.toThrow(
        /permission denied/,
      );
    });

    it('staff não lê a auditoria; owner lê só a da própria empresa', async () => {
      expect(await as(staffA, companyA, (tx) => count(tx, 'select 1 from app.audit_log'))).toBe(0);
      const companies = await as(ownerA, companyA, (tx) =>
        tx.query<{ company: string }>('select distinct company_id as company from app.audit_log'),
      );
      expect(companies).toEqual([{ company: companyA }]);
    });
  });

  // No Supabase, auth.uid() lê request.jwt.claim.sub (legado) antes de request.jwt.claims. Se as
  // funções lessem a identidade por outro caminho, vínculo, auditoria e RLS poderiam divergir.
  describe('ajuste C: vínculo, auditoria e RLS com a mesma identidade, auth.uid()', () => {
    const withLegacySub = <T>(userId: string, legacySub: string, fn: (tx: Queryable) => Promise<T>) =>
      as(userId, companyA, async (tx) => {
        await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [legacySub]);
        return fn(tx);
      });

    it('create_company: o owner e o ator da auditoria são auth.uid()', async () => {
      const legacy = await createUser(db);
      const row = await withLegacySub(outsider, legacy, async (tx) => {
        const [created] = await tx.query<{ id: string; uid: string }>(
          "select app.create_company('Clínica L', $1) as id, auth.uid() as uid",
          [TRACE],
        );
        return created;
      });
      expect(row?.uid).toBe(legacy);
      const seen = await as(legacy, row?.id ?? null, async (tx) => ({
        members: await tx.query('select user_id, role from app.memberships'),
        actors: await tx.query('select actor_user_id from app.audit_log'),
      }));
      expect(seen).toEqual({
        members: [{ user_id: legacy, role: 'owner' }],
        actors: [{ actor_user_id: legacy }],
      });
    });

    it('write_audit: a membership conferida e o ator são auth.uid()', async () => {
      await withLegacySub(staffA, adminA, (tx) =>
        tx.query("select app.write_audit('company.updated', 'company', $1, $2)", [companyA, TRACE]),
      );
      const actors = await as(ownerA, companyA, (tx) =>
        tx.query("select actor_user_id from app.audit_log where action = 'company.updated'"),
      );
      expect(actors).toEqual([{ actor_user_id: adminA }]);
    });

    it('nantis_definer tem só o mínimo: ler vínculos e inserir', async () => {
      const grants = await db.query(`
        select c.relname as table, a.privilege_type as privilege
        from pg_class c, aclexplode(c.relacl) a
        where c.relnamespace = 'app'::regnamespace and a.grantee = 'nantis_definer'::regrole
        order by 1, 2`);
      expect(grants).toEqual([
        { table: 'audit_log', privilege: 'INSERT' },
        { table: 'companies', privilege: 'INSERT' },
        { table: 'memberships', privilege: 'INSERT' },
        { table: 'memberships', privilege: 'SELECT' },
      ]);
      const [fns] = await db.query(`
        select
          to_regproc('app.jwt_claims') is null as no_jwt_claims,
          to_regproc('app.current_user_id') is null as no_current_user_id`);
      expect(fns).toEqual({ no_jwt_claims: true, no_current_user_id: true });
      // Ajuste F: o CREATE usado na troca de dono das funções não fica.
      const [schemas] = await db.query(`
        select
          has_schema_privilege('nantis_definer', 'app', 'CREATE') as create_app,
          has_schema_privilege('nantis_definer', 'app_api', 'CREATE') as create_app_api`);
      expect(schemas).toEqual({ create_app: false, create_app_api: false });
    });

    it('ajuste G: o definer lê a identidade só pelos wrappers, sem nada em auth e sem herdar papel', async () => {
      const [row] = await db.query(`
        select
          has_schema_privilege('nantis_definer', 'auth', 'USAGE') as definer_auth_usage,
          (select count(*)::int from pg_auth_members where member = 'nantis_definer'::regrole) as definer_member_of,
          has_schema_privilege('nantis_definer', 'app_identity', 'USAGE') as definer_usage,
          has_schema_privilege('authenticated', 'app_identity', 'USAGE') as authenticated_usage,
          has_schema_privilege('anon', 'app_identity', 'USAGE') as anon_usage,
          has_schema_privilege('nantis_api', 'app_identity', 'USAGE') as api_usage`);
      expect(row).toEqual({
        definer_auth_usage: false,
        definer_member_of: 0,
        definer_usage: true,
        authenticated_usage: false,
        anon_usage: false,
        api_usage: false,
      });
      // Wrappers: SECURITY DEFINER do papel que aplica as migrations (dono do schema app), search_path
      // vazio e execução só por nantis_definer.
      const wrappers = await db.query(`
        select
          p.proname as fn,
          p.prosecdef as definer,
          p.proowner = (select nspowner from pg_namespace where nspname = 'app') as owned_by_runner,
          p.proconfig as config,
          has_function_privilege('nantis_definer', p.oid, 'EXECUTE') as definer_execute,
          has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_execute,
          has_function_privilege('anon', p.oid, 'EXECUTE') as anon_execute,
          has_function_privilege('nantis_api', p.oid, 'EXECUTE') as api_execute
        from pg_proc p
        where p.pronamespace = 'app_identity'::regnamespace
        order by p.proname`);
      const expected = {
        definer: true,
        owned_by_runner: true,
        config: ['search_path=""'],
        definer_execute: true,
        authenticated_execute: false,
        anon_execute: false,
        api_execute: false,
      };
      expect(wrappers).toEqual([
        { fn: 'jwt', ...expected },
        { fn: 'uid', ...expected },
      ]);
    });
  });

  // No Supabase, auth.jwt() devolve o JSON inteiro de request.jwt.claim (legado) se existir, senão o
  // de request.jwt.claims; não há mistura de chaves entre os dois, e request.jwt.claim.company_id
  // (claim avulso do PostgREST antigo) não entra. A empresa atual tem de seguir exatamente auth.jwt(),
  // como a identidade segue auth.uid() no ajuste C; senão RLS e funções olhariam empresas diferentes.
  describe('ajuste K: empresa atual segue auth.jwt() quando request.jwt.claim e request.jwt.claims divergem', () => {
    const withLegacy = <T>(settings: Record<string, string>, fn: (tx: Queryable) => Promise<T>) =>
      as(staffA, companyA, async (tx) => {
        for (const [key, value] of Object.entries(settings)) {
          await tx.query('select set_config($1, $2, true)', [key, value]);
        }
        return fn(tx);
      });

    const current = (tx: Queryable) =>
      tx
        .query<{ jwt_company: string | null; company: string | null; role: string | null; visible: string[] }>(
          `select
             auth.jwt() ->> 'company_id' as jwt_company,
             app.current_company_id() as company,
             app.current_member_role()::text as role,
             coalesce((select array_agg(id order by id) from app.companies), '{}') as visible`,
        )
        .then(([row]) => row);

    beforeEach(async () => {
      await addMember(companyB, staffA, 'admin');
    });

    it('request.jwt.claim com company_id de B vence request.jwt.claims com A', async () => {
      const legacy = JSON.stringify({ sub: staffA, role: 'authenticated', company_id: companyB });
      expect(await withLegacy({ 'request.jwt.claim': legacy }, current)).toEqual({
        jwt_company: companyB,
        company: companyB,
        role: 'admin',
        visible: [companyB],
      });
    });

    it('request.jwt.claim sem company_id vence: sem empresa atual, nada visível (não cai para claims)', async () => {
      const legacy = JSON.stringify({ sub: staffA, role: 'authenticated' });
      expect(await withLegacy({ 'request.jwt.claim': legacy }, current)).toEqual({
        jwt_company: null,
        company: null,
        role: null,
        visible: [],
      });
    });

    it('request.jwt.claim vazio não conta: vale request.jwt.claims (empresa A)', async () => {
      expect(await withLegacy({ 'request.jwt.claim': '' }, current)).toEqual({
        jwt_company: companyA,
        company: companyA,
        role: 'staff',
        visible: [companyA],
      });
    });

    it('request.jwt.claim.company_id avulso (legado) é ignorado: vale o company_id de request.jwt.claims', async () => {
      expect(await withLegacy({ 'request.jwt.claim.company_id': companyB }, current)).toEqual({
        jwt_company: companyA,
        company: companyA,
        role: 'staff',
        visible: [companyA],
      });
    });
  });

  describe('company_id enviado pelo cliente é ignorado', () => {
    it('create_company não recebe company_id: só nome e traceId', async () => {
      const [row] = await db.query<{ args: string }>(
        "select pg_get_function_identity_arguments('app.create_company'::regproc) as args",
      );
      expect(row?.args).toBe('p_name text, p_trace_id text');
    });

    it('criar empresa com claim de B não cria nada em B: o dono vem do sub', async () => {
      const created = await asUser(db, { userId: outsider, companyId: companyB }, async (tx) => {
        const [row] = await tx.query<{ id: string }>('select app.create_company($1, $2) as id', ['Clínica C', TRACE]);
        return row?.id;
      });
      expect(created).not.toBe(companyB);
      expect(await as(ownerB, companyB, (tx) => count(tx, 'select 1 from app.memberships'))).toBe(1);
      expect(await nameOf(outsider, created ?? '')).toBe('Clínica C');
    });

    it('a primeira empresa do usuário vira a ativa; as seguintes, não', async () => {
      const user = await createUser(db);
      const first = await createCompany(user, 'Primeira');
      const second = await createCompany(user, 'Segunda');
      const rows = await as(user, first, (tx) =>
        tx.query<{ company: string; is_default: boolean }>(
          'select company_id as company, is_default from app.memberships where user_id = $1',
          [user],
        ),
      );
      expect(rows).toEqual([{ company: first, is_default: true }]);
      expect(second).not.toBe(first);
    });
  });

  describe('papéis anon e nantis_api', () => {
    it('anon não acessa o schema app', async () => {
      await expect(asRole(db, 'anon', (tx) => tx.query('select * from app.companies'))).rejects.toThrow(
        /permission denied/,
      );
    });

    it('ajuste C: nantis_api faz login, sem BYPASSRLS, NOINHERIT, membro só de authenticated', async () => {
      const [role] = await db.query(`
        select rolcanlogin, rolinherit, rolbypassrls, rolsuper, rolcreaterole, rolcreatedb
        from pg_roles where rolname = 'nantis_api'`);
      expect(role).toEqual({
        rolcanlogin: true,
        rolinherit: false,
        rolbypassrls: false,
        rolsuper: false,
        rolcreaterole: false,
        rolcreatedb: false,
      });
      const memberOf = await db.query<{ role: string }>(`
        select r.rolname as role from pg_auth_members m
        join pg_roles r on r.oid = m.roleid
        where m.member = 'nantis_api'::regrole`);
      expect(memberOf).toEqual([{ role: 'authenticated' }]);
    });

    it('ajuste C: nantis_api sem SET ROLE não tem privilégio em nada do schema app', async () => {
      const [row] = await db.query(`
        select
          has_schema_privilege('nantis_api', 'app', 'USAGE') as schema_usage,
          has_table_privilege('nantis_api', 'app.companies', 'SELECT') as companies,
          has_table_privilege('nantis_api', 'app.memberships', 'SELECT') as memberships,
          has_table_privilege('nantis_api', 'app.audit_log', 'SELECT') as audit_log`);
      expect(row).toEqual({ schema_usage: false, companies: false, memberships: false, audit_log: false });
    });

    it('ajuste E: membership_in_other_company fica em app_api, executável só por nantis_api', async () => {
      const fn = `'app_api.membership_in_other_company(uuid)'`;
      const [row] = await db.query(`
        select
          to_regprocedure('app.membership_in_other_company(uuid)') is null as gone_from_app,
          (select r.rolname from pg_proc p join pg_roles r on r.oid = p.proowner
           where p.oid = to_regprocedure(${fn})) as owner,
          (select prosecdef from pg_proc where oid = to_regprocedure(${fn})) as definer,
          has_schema_privilege('nantis_api', 'app_api', 'USAGE') as api_usage,
          has_function_privilege('nantis_api', ${fn}, 'EXECUTE') as api_execute,
          has_schema_privilege('authenticated', 'app_api', 'USAGE') as authenticated_usage,
          has_function_privilege('authenticated', ${fn}, 'EXECUTE') as authenticated_execute,
          has_schema_privilege('anon', 'app_api', 'USAGE') as anon_usage,
          has_function_privilege('anon', ${fn}, 'EXECUTE') as anon_execute,
          has_function_privilege('supabase_auth_admin', ${fn}, 'EXECUTE') as auth_admin_execute`);
      expect(row).toEqual({
        gone_from_app: true,
        owner: 'nantis_definer',
        definer: true,
        api_usage: true,
        api_execute: true,
        authenticated_usage: false,
        authenticated_execute: false,
        anon_usage: false,
        anon_execute: false,
        auth_admin_execute: false,
      });
    });

    it('ajuste E: authenticated não chama app_api.membership_in_other_company', async () => {
      await expect(
        as(ownerA, companyA, (tx) => tx.query('select app_api.membership_in_other_company($1)', [crypto.randomUUID()])),
      ).rejects.toThrow(/permission denied for schema app_api/);
    });
  });
});

// Comportamento real da sessão de login da API. SET SESSION AUTHORIZATION exige superusuário, que só
// existe no PGlite; no Postgres do CI vale a checagem de privilégios acima.
describe.runIf(!process.env.TEST_DATABASE_URL)('ajuste C: sessão logada como nantis_api (PGlite)', () => {
  let userA: string;
  let companyA: string;
  let membershipA: string;
  let membershipB: string;

  // Mesmo banco do arquivo; a sessão volta ao superusuário no fim, para não vazar para outro bloco.
  // Fixtures antes de trocar a sessão: nantis_api não grava em auth.users.
  beforeAll(async () => {
    await resetDatabase(db);
    const userB = await createUser(db);
    userA = await createUser(db);
    const create = async (userId: string) => {
      const [created] = await asUser(db, { userId }, (tx) =>
        tx.query<{ id: string }>("select app.create_company('Clínica', $1) as id", [TRACE]),
      );
      const [row] = await db.query<{ company: string; membership: string }>(
        'select company_id as company, id as membership from app.memberships where company_id = $1',
        [created?.id],
      );
      if (!row) throw new Error('empresa não criada');
      return row;
    };
    ({ company: companyA, membership: membershipA } = await create(userA));
    ({ membership: membershipB } = await create(userB));
    await db.exec('set session authorization nantis_api');
  });

  afterAll(async () => {
    await db.exec('reset session authorization');
  });

  it('sem SET ROLE não lê nada do schema app', async () => {
    await expect(db.query('select * from app.companies')).rejects.toThrow(/permission denied for schema app/);
  });

  it('pode assumir authenticated, e só ele', async () => {
    const [row] = await db.transaction(async (tx) => {
      await tx.query('set local role authenticated');
      return tx.query<{ role: string }>('select current_user as role');
    });
    expect(row).toEqual({ role: 'authenticated' });
    for (const other of ['postgres', 'nantis_definer', 'service_role', 'supabase_auth_admin']) {
      await expect(db.transaction((tx) => tx.query(`set local role ${other}`))).rejects.toThrow(
        /permission denied to set role/,
      );
    }
  });

  // A API consulta antes do SET ROLE, com os claims do JWT já verificado na transação.
  const otherCompany = (membershipId: string, setRole = false) =>
    db.transaction(async (tx) => {
      const claims = { sub: userA, role: 'authenticated', company_id: companyA };
      await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)]);
      if (setRole) await tx.query('set local role authenticated');
      const [row] = await tx.query<{ other: boolean }>('select app_api.membership_in_other_company($1) as other', [
        membershipId,
      ]);
      return row?.other;
    });

  it('ajuste E: antes do SET ROLE, diz se o vínculo é de outra empresa', async () => {
    expect(await otherCompany(membershipB)).toBe(true);
    expect(await otherCompany(membershipA)).toBe(false);
    expect(await otherCompany(crypto.randomUUID())).toBe(false);
  });

  it('ajuste E: depois do SET ROLE authenticated, não executa mais', async () => {
    await expect(otherCompany(membershipB, true)).rejects.toThrow(/permission denied for schema app_api/);
  });
});
