# Etapa 1 — Multiempresa, RLS e autenticação

Branch: `etapa-1`. Objetivo: o banco isola as empresas por RLS, a API autentica pelo JWT do Supabase e
nenhum `company_id` vem do cliente ou da IA (AGENTS.md, regras 1, 2 e 8).

## Decisões

- **Banco de testes híbrido:** PGlite (Postgres em WASM) local; Postgres real do Supabase no CI
  (`supabase db start`, job `banco-supabase`); projeto `nantis-dev` na nuvem só para login manual.
- **Migrations** em `packages/db/supabase/migrations`. O AGENTS.md não muda.
- **Imutabilidade:** até o merge na `main`, migrations ainda podem ser corrigidas no lugar, mesmo com a
  branch no remoto (só a `main` conta). Depois de entrarem na `main`, nunca mudam; correção = migration
  nova (`pnpm check:migrations`, que compara com a `main`).
- **Schema `app` fora do PostgREST.** `audit_log` só inserção, sem `updated_at`. RLS ligado, forçado e
  negando por padrão em toda tabela.
- **Rotas desta etapa:**
  - `GET /me`
  - `POST /companies`
  - `GET /companies/:id`
  - `PATCH /companies/:id` (owner/admin, só `name`)
  - `DELETE /memberships/:id` (owner)
  - Tentativa cross-tenant = **404**, com log `TENANT_MISMATCH` e `securityEvent`.
- **`AUTH_TOKEN_INVALID`** separado da expiração; a resposta 401 é idêntica nos dois casos.
- **JWT:** só ES256/RS256 via JWKS; recusar HS256 e `none`; checar `iss`, `aud`, `exp` e `sub` UUID.
  Membership conferida no banco a cada requisição.
- **Fora desta etapa:** tela de login (NAN-6). Idempotência do `POST /companies`: `TODO` com issue
  própria.
- **Projeto Supabase de dev:** o responsável cria o projeto e ativa o hook no painel; a etapa entrega
  o passo a passo.
- **Memória dos testes (máquina de 8 GB):** suíte do db com um único worker, `--liftoff-only` (o
  compilador otimizador de WASM do V8 estoura a memória ao compilar o PGlite), um PGlite por arquivo
  e `resetDatabase` entre testes.

## Commits

Feitos:

1. `chore(db)`: pacote db, Supabase CLI e banco de teste PGlite com shim
2. `feat(db)`: função `uuid_generate_v7`
3. `feat(db)`: companies, memberships e audit_log com RLS negando por padrão
4. `test(db)`: isolamento entre empresas no banco
5. `feat(db)`: custom access token hook com company_id

Correções da revisão do Codex (antes do 6):

- `chore`: `.gitattributes` com `eol=lf` e este plano
- A. `test(db)`: suíte estável em máquina de 8 GB
- B. matriz completa de isolamento (SELECT/INSERT/UPDATE/DELETE × companies/memberships/audit_log,
  inclusive negados por ACL; membro removido e anon)
- C. auditoria e membership com a mesma identidade, `auth.uid()`; definer com o mínimo
- D. migration falha com `nantis_api`/`nantis_definer` preexistentes incompatíveis;
  `grant authenticated to nantis_api with inherit false, set true`
- E. `membership_in_other_company` em `app_api`, executável só por `nantis_api`, antes do `SET ROLE`

**Pausa:** relatório para o Codex revisar A a E antes de seguir.

Correções da segunda revisão do Codex:

- F. `fix(db)`: CREATE temporário para `nantis_definer` assumir as funções sem superusuário
- G. `fix(db)`: identidade do `nantis_definer` por wrappers em `app_identity`, sem USAGE em `auth`
- H. `test(db)`: membro de A e B com claim de A não alcança B; owner removido no DELETE
- I. `test(db)`: anon sem USAGE no schema `app_api`
- J. `test(db)`: matriz dual com SELECT nas três tabelas; owner em A e staff em B
- K. `test(db)`: empresa atual segue `auth.jwt()` com `request.jwt.claim` e `request.jwt.claims`
  divergentes; papel `migrator` documentado

6. `ci`: imutabilidade das migrations e test:isolation (inclui o job `banco-supabase`)

**Pausa:** relatório para o Codex revisar F a K e o 6 antes de seguir.

A seguir:

7. `feat(shared)`: securityEvent no catálogo e AUTH_TOKEN_INVALID (NAN-2)
8. `feat(api)`: verificação do JWT do Supabase e guard de autenticação
9. `feat(api)`: contexto de tenant no AsyncLocalStorage e TenantDb (fecha NAN-1)
10. `feat(api)`: guard de papel por rota
11. `feat(api)`: GET /me e POST /companies com auditoria
12. `test(api)`: isolamento via API e company_id do cliente ignorado
13. `docs`: ADR-0003, catálogo de erros e .env.example

Antes de cada commit: `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm format:check`, `pnpm check:markers` e
`pnpm check:migrations`.
