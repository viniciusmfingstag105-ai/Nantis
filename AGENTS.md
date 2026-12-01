# Nantis — regras para agentes

Este arquivo vale para todos os agentes de código (Codex, Claude Code e outros).
O CLAUDE.md importa este arquivo. Regra nova entra aqui, não em outro lugar.

## Projeto

SaaS multiempresa de atendimento com IA no WhatsApp para clínicas.
Monorepo pnpm + Turborepo:

- `apps/web` — Next.js: painel e PWA
- `apps/api` — NestJS: API, webhooks, worker, servidor MCP
- `packages/db` — esquema, migrações, políticas RLS
- `packages/shared` — tipos, esquemas Zod, códigos de erro
- `packages/config` — ESLint, TypeScript, Prettier
- `skills/` — SKILL.md versionados + cenários de teste
- `docs/` — ADRs, runbooks, catálogo de erros
- `infra/` — docker-compose, Caddyfile, scripts de deploy e backup

Leia `docs/adr/` antes de mudar a arquitetura.

## Comandos

- Instalar: `pnpm install`
- Rodar tudo: `pnpm dev`
- Testes: `pnpm test` | só um pacote: `pnpm --filter api test`
- Lint e tipos: `pnpm lint && pnpm typecheck`
- Verificar marcas TODO/FIXME: `pnpm check:markers`
- Relatório de marcas: `pnpm report:markers`
- Migração nova: `pnpm --filter db migrate:new <nome>`

## Regras inegociáveis

1. Todo acesso a dados recebe `companyId` do contexto autenticado. Nunca de parâmetro da IA ou do cliente.
2. Toda tabela nova tem `company_id`, índice e política RLS. Adicione o teste de isolamento entre empresas.
3. Toda entrada externa é validada com Zod (HTTP, webhook, ferramenta da IA).
4. Nunca escreva segredos em código, testes, logs ou fixtures. Use variáveis de ambiente (veja `.env.example`).
5. Erros usam códigos de `packages/shared/src/errors.ts` e são documentados em `docs/errors.md`.
6. Webhooks, filas e ações da IA são idempotentes.
7. Dinheiro em centavos (inteiro). Datas em UTC no banco; `America/Sao_Paulo` só na exibição.
8. Ferramentas da IA: esquema estrito, escopo do contato atual, sem acesso direto ao banco. A IA nunca calcula preço.
9. Logs em JSON (pino) com `traceId` e `companyId`; mascarar telefone, e-mail, CPF e tokens.
10. Nada de API não oficial do WhatsApp (Evolution, Baileys e similares).
11. Logs nunca recebem texto de mensagens, nomes de pessoas ou conteúdo de conversas; apenas IDs (contactId, conversationId, companyId).
12. Log só pelo `AppLogger` (`apps/api/src/logging/logger.ts`): `log.info|warn(event, fields?)` e `log.error(event, err, fields?)`, com `event` do catálogo `events.ts` (nunca texto livre) e sem interpolação (`%j`, `%s`).
    `fields` aceita só chaves permitidas (IDs terminados em `Id`, código, status, método, rota, contagens, durações); o resto é descartado e listado em `droppedFields`. `traceId`, `companyId` e `userId` vêm sempre do contexto.
    Erros registram só `errName`, `code` e os frames da stack, nunca a mensagem. `pino` só dentro de `src/logging` e `console.*` é proibido (ESLint).
13. Chaves primárias são UUID v7; nunca inteiros sequenciais.

## Como trabalhar

- Tarefa com mais de um arquivo: escreva o plano (arquivos afetados, passos, testes) e espere aprovação.
- Faça mudanças pequenas. Rode `pnpm lint`, `pnpm typecheck` e `pnpm test` antes de concluir.
- Bug corrigido = teste que falhava antes da correção.
- Funções públicas de service, ferramentas da IA e handlers de webhook levam bloco TSDoc no padrão abaixo.
- Marque pontos de atenção com as tags:
  - `TODO(NAN-123)` — algo a fazer depois (exige issue)
  - `FIXME(NAN-123)` — algo errado conhecido (exige issue; o CI falha sem ela)
  - `HACK(NAN-123)` — solução temporária (exige issue)
  - `SECURITY:` — ponto sensível; mudanças exigem revisão do outro agente
  - `PERF:` — gargalo conhecido
- Nunca rode comandos destrutivos, migrações em produção ou `git push --force` sem autorização explícita.
- Você não tem acesso a produção: sem chaves reais, sem SSH na VPS, sem banco de produção.
- Commits no padrão Conventional Commits: `feat(scheduling): trava de concorrência na reserva`.

## Padrão de comentários (TSDoc, em português)

```ts
/**
 * O que faz, em uma frase.
 *
 * Regras: as regras de negócio que esta função garante.
 * Segurança: como respeita empresa, permissão e dados sensíveis.
 * Idempotência: o que acontece se for chamada duas vezes.
 *
 * @param ... descrição de cada parâmetro
 * @returns o que retorna
 * @throws CODIGO_DO_ERRO quando acontece
 * @see docs/adr/... ou docs/runbooks/... quando houver
 */
```

Comentários explicam o porquê e as regras, não o que o código já diz.
Se precisar de mais de 3 linhas para explicar o que a função faz, divida a função.

## Revisão

Ao revisar um PR, use `.github/pull_request_template.md` e reporte por severidade:

- **Bloqueante** — quebra isolamento, segurança, idempotência ou perde dados
- **Importante** — bug provável, falta de teste, erro sem código
- **Sugestão** — legibilidade, nomes, simplificação

Prioridade de revisão: isolamento entre empresas > segurança > idempotência > testes > o resto.
