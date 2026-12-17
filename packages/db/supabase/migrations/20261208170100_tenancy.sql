-- tenancy: empresas, vínculos (papéis), auditoria e RLS negando por padrão.
-- Regras: migration aplicada nunca é editada; mudança = migration nova. Decisões em docs/adr/0003.
--
-- SECURITY: este arquivo define o isolamento entre empresas. Mudanças exigem revisão do outro agente.
--
-- Modelo de acesso:
--   - O company_id vem SÓ do claim `company_id` do JWT (custom access token hook), lido por
--     auth.jwt(). Nenhuma função recebe company_id do cliente.
--   - Identidade = auth.uid(), a mesma que o Supabase usa no RLS. Vínculo, auditoria e políticas
--     leem o usuário só por ela, para nunca divergirem (auth.uid() lê request.jwt.claim.sub, legado,
--     antes de request.jwt.claims). As funções do nantis_definer chegam nela por app_identity.
--   - O claim só vale com membership no banco: app.current_company_id() devolve null se o usuário
--     não for (ou deixou de ser) membro da empresa do claim.
--   - RLS ligado e forçado em todas as tabelas. Sem política, nada passa.

-- ---------------------------------------------------------------------------------------------
-- Papéis
-- ---------------------------------------------------------------------------------------------
-- nantis_definer: dono das funções SECURITY DEFINER. Sem login, sem BYPASSRLS, sem herança. As
--   políticas que ele usa (`... to nantis_definer`) só valem para ele; por isso, quando uma função
--   roda como nantis_definer, o Postgres não avalia as políticas de `authenticated` (que chamam a
--   própria função): não há recursão, e o RLS continua forçado para todos os outros papéis.
-- nantis_api: login da API. Sem BYPASSRLS, NOINHERIT (não herda os privilégios de authenticated):
--   sem `SET ROLE authenticated` não lê nada de `app`. Sem senha aqui: a senha é definida no painel
--   do Supabase e fica só na DATABASE_URL do .env.
--
-- Papel que já existe (outro ambiente, criação manual) só é aceito se for igual ao que seria criado:
-- mesmos atributos, membro de nenhum papel (nantis_api: só de authenticated, sem herdar e sem ADMIN)
-- e concedido a ninguém além de quem aplica a migration. Senão a migration falha e diz o porquê.
do $$
declare
  v_problems text;
begin
  if not exists (select 1 from pg_roles where rolname = 'nantis_definer') then
    create role nantis_definer nologin noinherit nobypassrls;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'nantis_api') then
    create role nantis_api login noinherit nobypassrls;
  end if;

  select string_agg(problem, '; ' order by problem)
  into v_problems
  from (
    select r.rolname || ': ' || a.attribute as problem
    from pg_roles r
    cross join lateral (values
      (case when r.rolsuper then 'SUPERUSER' end),
      (case when r.rolbypassrls then 'BYPASSRLS' end),
      (case when r.rolinherit then 'INHERIT' end),
      (case when r.rolcreaterole then 'CREATEROLE' end),
      (case when r.rolcreatedb then 'CREATEDB' end),
      (case when r.rolreplication then 'REPLICATION' end),
      (case when r.rolname = 'nantis_definer' and r.rolcanlogin then 'LOGIN' end),
      (case when r.rolname = 'nantis_api' and not r.rolcanlogin then 'NOLOGIN' end)
    ) as a(attribute)
    where r.rolname in ('nantis_definer', 'nantis_api') and a.attribute is not null
    union all
    -- O que eles podem virar.
    select m.member::regrole::text || ': membro de ' || m.roleid::regrole::text
    from pg_auth_members m
    where m.member in ('nantis_definer'::regrole, 'nantis_api'::regrole)
      and not (
        m.member = 'nantis_api'::regrole
        and m.roleid = 'authenticated'::regrole
        and m.set_option and not m.inherit_option and not m.admin_option
      )
    union all
    -- Quem pode virar eles.
    select m.roleid::regrole::text || ': concedido a ' || m.member::regrole::text
    from pg_auth_members m
    where m.roleid in ('nantis_definer'::regrole, 'nantis_api'::regrole)
      and m.member <> current_user::regrole
  ) problems;

  if v_problems is not null then
    raise exception 'papéis preexistentes incompatíveis: %', v_problems
      using errcode = 'object_not_in_prerequisite_state';
  end if;
end
$$;

-- A API só pode trocar para authenticated (SET ROLE) e não herda os privilégios dele. Explícito, para
-- não depender do atributo NOINHERIT do papel.
grant authenticated to nantis_api with inherit false, set true;
-- Quem aplica as migrations precisa poder transferir a posse das funções para nantis_definer.
grant nantis_definer to current_user;

-- ---------------------------------------------------------------------------------------------
-- Tabelas
-- ---------------------------------------------------------------------------------------------
-- companies é a raiz do tenant: o id dela é o company_id das demais tabelas.
create table app.companies (
  id uuid primary key default app.uuid_generate_v7(),
  name text not null check (char_length(name) between 2 and 120 and name = btrim(name)),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create type app.member_role as enum ('owner', 'admin', 'staff');

create table app.memberships (
  id uuid primary key default app.uuid_generate_v7(),
  company_id uuid not null references app.companies (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role app.member_role not null,
  -- Empresa ativa do usuário: a que o hook coloca no JWT.
  is_default boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, user_id)
);
create index memberships_user_id_idx on app.memberships (user_id);
create unique index memberships_one_default_per_user on app.memberships (user_id) where is_default;

-- Só inserção (sem updated_at): nada é alterado ou apagado. Sem payload livre: só colunas tipadas,
-- para nenhum dado pessoal entrar (AGENTS.md regra 11).
create table app.audit_log (
  id uuid primary key default app.uuid_generate_v7(),
  company_id uuid not null references app.companies (id),
  actor_user_id uuid,
  action text not null check (action in ('company.created', 'company.updated', 'membership.deleted')),
  target_type text not null check (target_type in ('company', 'membership')),
  target_id uuid not null,
  trace_id text not null check (trace_id ~* '^[0-9a-f-]{16,36}$'),
  created_at timestamptz not null default now()
);
create index audit_log_company_created_idx on app.audit_log (company_id, created_at desc);

-- ---------------------------------------------------------------------------------------------
-- Gatilhos
-- ---------------------------------------------------------------------------------------------
create function app.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger companies_set_updated_at before update on app.companies
  for each row execute function app.set_updated_at();
create trigger memberships_set_updated_at before update on app.memberships
  for each row execute function app.set_updated_at();

-- Defesa extra: nem o dono da tabela altera ou apaga a auditoria sem desligar o gatilho.
create function app.reject_audit_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'audit_log é só inserção' using errcode = 'insufficient_privilege';
end;
$$;

create trigger audit_log_reject_update_delete before update or delete on app.audit_log
  for each row execute function app.reject_audit_mutation();
create trigger audit_log_reject_truncate before truncate on app.audit_log
  for each statement execute function app.reject_audit_mutation();

-- ---------------------------------------------------------------------------------------------
-- app_identity: a identidade para as funções do nantis_definer
-- ---------------------------------------------------------------------------------------------
-- nantis_definer não recebe nada no schema auth (no Supabase, quem aplica a migration nem pode
-- conceder) e não herda authenticated. Lê auth.uid()/auth.jwt() por estes wrappers, donos de quem
-- aplica a migration (postgres no Supabase), que só repassam o valor: a precedência de claims do
-- Supabase (request.jwt.claim.sub antes de request.jwt.claims) continua a mesma.
create schema app_identity;
revoke all on schema app_identity from public;

create function app_identity.uid()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select auth.uid();
$$;

create function app_identity.jwt()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select auth.jwt();
$$;

revoke all on function app_identity.uid(), app_identity.jwt() from public;
grant usage on schema app_identity to nantis_definer;
grant execute on function app_identity.uid(), app_identity.jwt() to nantis_definer;

-- ---------------------------------------------------------------------------------------------
-- Funções SECURITY DEFINER (dono: nantis_definer)
-- ---------------------------------------------------------------------------------------------
-- SECURITY: empresa atual = claim company_id, só se o usuário for membro dela agora.
create function app.current_company_id()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select m.company_id
  from app.memberships m
  where m.user_id = app_identity.uid()
    and m.company_id = nullif(app_identity.jwt() ->> 'company_id', '')::uuid;
$$;

-- SECURITY: papel do usuário na empresa atual (null sem membership).
create function app.current_member_role()
returns app.member_role
language sql
stable
security definer
set search_path = ''
as $$
  select m.role
  from app.memberships m
  where m.user_id = app_identity.uid()
    and m.company_id = nullif(app_identity.jwt() ->> 'company_id', '')::uuid;
$$;

-- SECURITY: cria a empresa e torna o usuário do JWT owner, na mesma transação, com auditoria.
-- Não recebe company_id nem user_id: o dono é auth.uid(). A primeira empresa vira a ativa.
create function app.create_company(p_name text, p_trace_id text)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user uuid := app_identity.uid();
  v_company uuid := app.uuid_generate_v7();
begin
  if v_user is null then
    raise exception 'usuário não autenticado' using errcode = 'insufficient_privilege';
  end if;
  insert into app.companies (id, name) values (v_company, p_name);
  insert into app.memberships (company_id, user_id, role, is_default)
  values (
    v_company,
    v_user,
    'owner',
    not exists (select 1 from app.memberships m where m.user_id = v_user and m.is_default)
  );
  insert into app.audit_log (company_id, actor_user_id, action, target_type, target_id, trace_id)
  values (v_company, v_user, 'company.created', 'company', v_company, p_trace_id);
  return v_company;
end;
$$;

-- SECURITY: única forma de gravar auditoria fora de create_company. Ator = auth.uid(); empresa =
-- app.current_company_id() (exige membership). Chamada na mesma transação da ação auditada.
create function app.write_audit(p_action text, p_target_type text, p_target_id uuid, p_trace_id text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_company uuid := app.current_company_id();
begin
  if v_company is null then
    raise exception 'sem empresa atual' using errcode = 'insufficient_privilege';
  end if;
  insert into app.audit_log (company_id, actor_user_id, action, target_type, target_id, trace_id)
  values (v_company, app_identity.uid(), p_action, p_target_type, p_target_id, p_trace_id);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- app_api: funções só da API (nantis_api), chamadas ANTES do SET ROLE authenticated
-- ---------------------------------------------------------------------------------------------
-- Schema separado: nantis_api não tem nada em `app` e authenticated não tem nada aqui. Fora do
-- PostgREST, como `app`.
create schema app_api;
revoke all on schema app_api from public;

-- SECURITY: diz se o vínculo existe em OUTRA empresa, para a API registrar TENANT_MISMATCH (evento
-- de segurança) em vez de NOT_FOUND. A resposta HTTP é idêntica nos dois casos. Só nantis_api executa,
-- antes do SET ROLE e com os claims do JWT verificado já na transação: um usuário (authenticated) não
-- consegue sondar ids de outras empresas.
create function app_api.membership_in_other_company(p_membership_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from app.memberships m
    where m.id = p_membership_id
      and m.company_id is distinct from app.current_company_id()
  );
$$;

-- Sem superusuário (postgres do Supabase), o novo dono precisa de CREATE no schema da função. O CREATE
-- vale só durante a troca de dono, na mesma transação da migration; a posse fica, o CREATE não.
grant create on schema app, app_api to nantis_definer;
alter function app.current_company_id() owner to nantis_definer;
alter function app.current_member_role() owner to nantis_definer;
alter function app.create_company(text, text) owner to nantis_definer;
alter function app.write_audit(text, text, uuid, text) owner to nantis_definer;
alter function app_api.membership_in_other_company(uuid) owner to nantis_definer;
revoke create on schema app, app_api from nantis_definer;

-- ---------------------------------------------------------------------------------------------
-- RLS: ligado e forçado; sem política, nada passa
-- ---------------------------------------------------------------------------------------------
alter table app.companies enable row level security;
alter table app.companies force row level security;
alter table app.memberships enable row level security;
alter table app.memberships force row level security;
alter table app.audit_log enable row level security;
alter table app.audit_log force row level security;

-- companies
create policy companies_select_member on app.companies
  for select to authenticated
  using (id = (select app.current_company_id()));
create policy companies_update_admin on app.companies
  for update to authenticated
  using (id = (select app.current_company_id()) and (select app.current_member_role()) in ('owner', 'admin'))
  with check (id = (select app.current_company_id()));
create policy companies_insert_definer on app.companies
  for insert to nantis_definer
  with check (true);

-- memberships
create policy memberships_select_member on app.memberships
  for select to authenticated
  using (company_id = (select app.current_company_id()));
-- Owner remove membros; ninguém remove um owner (nem a si mesmo) por aqui.
create policy memberships_delete_owner on app.memberships
  for delete to authenticated
  using (
    company_id = (select app.current_company_id())
    and (select app.current_member_role()) = 'owner'
    and role <> 'owner'
  );
create policy memberships_select_definer on app.memberships
  for select to nantis_definer
  using (true);
create policy memberships_insert_definer on app.memberships
  for insert to nantis_definer
  with check (true);

-- audit_log: leitura para owner/admin da empresa; inserção só pelas funções (nantis_definer).
-- Não há política de INSERT para authenticated.
create policy audit_log_select_admin on app.audit_log
  for select to authenticated
  using (company_id = (select app.current_company_id()) and (select app.current_member_role()) in ('owner', 'admin'));
create policy audit_log_insert_definer on app.audit_log
  for insert to nantis_definer
  with check (true);

-- ---------------------------------------------------------------------------------------------
-- Privilégios (mínimos). anon e service_role não recebem nada em app.
-- ---------------------------------------------------------------------------------------------
revoke all on all tables in schema app from public;
revoke all on all functions in schema app from public;
alter default privileges in schema app revoke execute on functions from public;

grant usage on schema app to authenticated, nantis_definer;

grant select on app.companies, app.memberships, app.audit_log to authenticated;
grant update (name) on app.companies to authenticated;
grant delete on app.memberships to authenticated;

grant select on app.memberships to nantis_definer;
grant insert on app.companies, app.memberships, app.audit_log to nantis_definer;

-- nantis_definer: só o que as funções SECURITY DEFINER usam (ler vínculos, inserir, gerar id; a
-- identidade vem de app_identity). Nada de UPDATE, DELETE, leitura de companies/audit_log ou schema auth.
grant execute on function app.uuid_generate_v7() to nantis_definer;
grant execute on function
  app.current_company_id(),
  app.current_member_role(),
  app.create_company(text, text),
  app.write_audit(text, text, uuid, text)
to authenticated;

revoke all on function app_api.membership_in_other_company(uuid) from public;
grant usage on schema app_api to nantis_api;
grant execute on function app_api.membership_in_other_company(uuid) to nantis_api;
