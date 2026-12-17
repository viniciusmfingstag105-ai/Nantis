-- access_token_hook: coloca o claim company_id (empresa ativa) no JWT emitido pelo Supabase Auth.
-- Regras: migration aplicada nunca é editada; mudança = migration nova. Decisões em docs/adr/0003.
--
-- SECURITY: é daqui que vem o company_id que o RLS e a API usam. Mudanças exigem revisão do outro
-- agente. Ativação: painel do Supabase > Authentication > Hooks > Custom Access Token, apontando
-- para app.custom_access_token_hook (no CLI: [auth.hook.custom_access_token] em config.toml).
--
-- Regras do hook:
--   - Empresa ativa = membership com is_default; sem ela, a mais antiga. Sem membership, nenhum
--     company_id (qualquer company_id que chegue no evento é removido).
--   - Não lê outras tabelas nem grava nada; é rápido e idempotente (mesma entrada, mesma saída).
--   - O claim pode ficar desatualizado até a renovação do token. Por isso o RLS e a API conferem a
--     membership no banco a cada requisição (app.current_company_id).
create function app.custom_access_token_hook(event jsonb)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_claims jsonb := coalesce(event -> 'claims', '{}'::jsonb) - 'company_id';
  v_company uuid;
begin
  select m.company_id
  into v_company
  from app.memberships m
  where m.user_id = (event ->> 'user_id')::uuid
  order by m.is_default desc, m.created_at asc, m.id asc
  limit 1;

  if v_company is not null then
    v_claims := jsonb_set(v_claims, '{company_id}', to_jsonb(v_company::text));
  end if;

  return jsonb_set(event, '{claims}', v_claims);
end;
$$;

-- Só o Supabase Auth executa o hook.
revoke all on function app.custom_access_token_hook(jsonb) from public, anon, authenticated;
grant execute on function app.custom_access_token_hook(jsonb) to supabase_auth_admin;

-- O hook roda como supabase_auth_admin: ele lê memberships (e nada mais do schema app).
grant usage on schema app to supabase_auth_admin;
grant select on app.memberships to supabase_auth_admin;
create policy memberships_select_auth_hook on app.memberships
  for select to supabase_auth_admin
  using (true);
