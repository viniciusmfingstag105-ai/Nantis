## O que muda e por quê

Issue: NAN-___

## Como testar

1.

## Riscos conhecidos

-

## Checklist

- [ ] Dados filtrados pelo `companyId` do contexto; tabela nova com RLS e teste de isolamento
- [ ] Entradas externas validadas com Zod
- [ ] Nenhum segredo em código, teste, log ou fixture
- [ ] Erros com código do catálogo e `docs/errors.md` atualizado
- [ ] Webhooks, filas e ações da IA idempotentes
- [ ] Ferramentas da IA com esquema estrito e escopo do contato atual
- [ ] Testes novos cobrindo o comportamento (bug corrigido = teste que falhava)
- [ ] Funções públicas comentadas no padrão TSDoc
- [ ] Marcas TODO/FIXME/HACK com número de issue
- [ ] Migração reversível e testada em homologação
- [ ] Revisado pelo outro agente (Claude Code ou Codex) e lido pelo responsável

## Revisão do agente

<!-- O agente revisor lista os achados por severidade: Bloqueante / Importante / Sugestão -->
