-- Shim mínimo do que o Supabase já traz pronto, para aplicar as migrations no PGlite (testes).
--
-- Regras: só o necessário para as migrations e o RLS se comportarem como no Supabase:
--   - papéis anon, authenticated, service_role e supabase_auth_admin (sem login);
--   - schema auth com auth.users (alvo das chaves estrangeiras) e auth.uid()/auth.jwt(), que leem
--     request.jwt.claims como o Supabase faz.
-- Nunca é aplicado num banco Supabase real: lá tudo isso já existe. O CI roda a mesma suíte contra
-- a imagem real do Supabase para pegar diferenças entre este shim e o original.

create role anon nologin noinherit;
create role authenticated nologin noinherit;
create role service_role nologin noinherit bypassrls;
create role supabase_auth_admin nologin noinherit;

create schema auth;

create table auth.users (
  id uuid primary key,
  email text,
  created_at timestamptz not null default now()
);

-- Mesma definição do Supabase: as chaves legadas (request.jwt.claim e request.jwt.claim.sub) têm
-- precedência sobre request.jwt.claims.
create function auth.jwt() returns jsonb
language sql stable
as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')
  )::jsonb
$$;

create function auth.uid() returns uuid
language sql stable
as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
$$;

grant usage on schema auth to anon, authenticated, service_role, supabase_auth_admin;
grant execute on function auth.jwt(), auth.uid() to anon, authenticated, service_role;
