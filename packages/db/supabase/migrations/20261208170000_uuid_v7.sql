-- uuid_v7: schema da aplicação e gerador de UUID v7 (chaves primárias, AGENTS.md regra 13).
-- Regras: migration aplicada nunca é editada; mudança = migration nova.

-- O schema `app` guarda os dados da aplicação. Ele fica fora do PostgREST (a anon key é pública);
-- só a API acessa, e o RLS vale mesmo assim (ADR-0003).
create schema if not exists app;
revoke all on schema app from public;

-- UUID v7 (RFC 9562): 48 bits de milissegundos Unix + bits aleatórios, ordenável pelo tempo.
-- Usa só o núcleo do Postgres (gen_random_uuid, sem extensão), para valer igual no Supabase, no
-- PGlite dos testes e no CI. Parte do UUID v4 aleatório, grava o horário nos 6 primeiros bytes e
-- troca a versão de 4 para 7 (bits 52 e 53); a variante RFC já vem do v4.
-- Quando o Supabase oferecer uuidv7() nativo (Postgres 18+), uma migration nova troca os defaults.
create or replace function app.uuid_generate_v7()
returns uuid
language sql
volatile
parallel safe
set search_path = ''
as $$
  select encode(
    set_bit(
      set_bit(
        overlay(
          uuid_send(gen_random_uuid())
          placing substring(int8send((extract(epoch from clock_timestamp()) * 1000)::bigint) from 3)
          from 1 for 6
        ),
        52, 1
      ),
      53, 1
    ),
    'hex'
  )::uuid;
$$;

revoke all on function app.uuid_generate_v7() from public;

comment on function app.uuid_generate_v7() is
  'UUID v7 (RFC 9562) só com o núcleo do Postgres. Default das chaves primárias (AGENTS.md regra 13).';
