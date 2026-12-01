# Nantis

Assistente de IA para clínicas: atende leads no WhatsApp, agenda, acompanha o CRM e ajuda o dono
com números e conteúdo.

## Arquivos iniciais deste pacote

| Arquivo | Para quê |
| --- | --- |
| `AGENTS.md` | Regras para todos os agentes de código (Codex lê direto) |
| `CLAUDE.md` | Importa o AGENTS.md + extras do Claude Code |
| `.github/pull_request_template.md` | Checklist de todo PR |
| `.github/ISSUE_TEMPLATE/` | Modelos de issue: bug, correção da IA, segurança |
| `.github/workflows/ci.yml` | CI: gitleaks, marcas, lint, tipos, testes, auditoria |
| `docs/errors.md` + `packages/shared/src/errors.ts` | Catálogo de códigos de erro |
| `docs/adr/` | Decisões de arquitetura (modelo + ADR-0001) |
| `docs/runbooks/` | O que fazer quando algo quebra (modelo + incidente) |
| `scripts/markers.mjs` | Verifica e lista TODO/FIXME/HACK/SECURITY/PERF |
| `.env.example` | Variáveis necessárias, sem valores |

## Primeiros passos

1. Crie o repositório privado `nantis` no GitHub e copie estes arquivos para a raiz.
2. Ative a proteção da branch `main` (sem push direto, CI obrigatório).
3. Crie as etiquetas: `S1`, `S2`, `S3`, `S4`, `bug`, `ia`, `correcao-ia`, `seguranca`, `triagem`
   e as áreas `whatsapp`, `agenda`, `crm`, `painel`, `cobranca`, `infra`.
4. Abra o VS Code com as extensões Claude Code e Codex e peça ao Claude Code o plano da Etapa 0
   (monorepo pnpm + Turborepo com `apps/web`, `apps/api` e `packages/*`).

## Comandos

```bash
pnpm install
pnpm dev
pnpm test
pnpm check:markers    # falha se TODO/FIXME/HACK não tiver issue
pnpm report:markers   # gera docs/markers-report.md
```
"# Nantis" 
