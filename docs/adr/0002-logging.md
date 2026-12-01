# ADR-0002: Logger da API com lista permitida e mascaramento como última camada

- Data: 2026-12-01
- Status: aceita

## Contexto

A Nantis atende conversas de pacientes no WhatsApp. Um log com texto de mensagem, nome, telefone ou
CPF vira vazamento de dado de saúde (LGPD), e um log com `traceId` ou `companyId` errado quebra a
investigação de incidentes e a auditoria entre empresas.

A primeira versão do logger confiava só no mascaramento (expressões regulares sobre o objeto
logado). A revisão da Etapa 0 mostrou quatro brechas nessa versão:

- interpolação `%j`, `Error` como argumento e bindings de `child()` escapavam do mascaramento;
- a mensagem de erros do Nest levava a query da URL (nomes, conteúdo) para o log;
- o mascaramento alterava traceIds válidos e quebrava a correlação;
- o payload sobrescrevia o `traceId` e o `companyId` do contexto.

## Decisão

O código de aplicação loga só pelo `AppLogger` (`apps/api/src/logging/logger.ts`), uma API restrita
sobre o pino. As proteções vêm da estrutura da API; o mascaramento fica como última camada.

1. **Evento fixo, sem texto livre.** `log.info|warn|debug(event, fields?)` e
   `log.error|fatal(event, err, fields?)`. O `event` vem do catálogo `events.ts`; um nome fora dele
   vira `log.unknown_event`. Não há interpolação.
2. **Lista permitida.** `fields` aceita só `code`, `status`, `method`, `route`, `durationMs`,
   `count`, `attempt`, `port`, `securityEvent` e `context`, com valor primitivo (textos cortados em
   200 caracteres). Também aceita chaves terminadas em `Id`, mas só com valor de ID. O resto é
   descartado, e só o nome da chave vai para `droppedFields`. O `child()` segue a mesma regra.

   **IDs no log são sempre UUID ou hexadecimal com letra; contagens e números vão em campos da
   lista permitida (ex.: `count`, `durationMs`).** Na prática, uma chave `...Id` aceita só UUID ou
   hexadecimal de 16 a 64 caracteres com ao menos uma letra a-f. Números e textos só com dígitos
   são descartados, porque um telefone ou CPF teria esse formato e, como número, nem passaria pelo
   mascaramento de texto.
3. **O contexto vence.** `traceId`, `companyId` e `userId` vêm sempre do AsyncLocalStorage, em duas
   camadas: o `AppLogger` descarta essas chaves de `fields`, e o pino base usa `mixinMergeStrategy`
   para o contexto vencer o payload. O parse da linha final fica com a última ocorrência de cada
   chave, que é a do contexto, então os bindings de `child()` também perdem.
4. **Erro sem mensagem.** Erros registram `errName`, `code` (se for `AppError`) e só as linhas
   `at ...` da stack. A mensagem pode conter URL, query, nomes ou conversa, por isso nunca vai para
   o log. O filtro de exceções registra método e padrão da rota, nunca URL, query ou corpo.
5. **Mascaramento como última camada.** O hook `streamWrite` do pino mascara a linha já serializada
   (telefone, e-mail, CPF, tokens, pares `senha=`/`"password":"..."` e campos com nome sensível).
   Os campos de contexto ficam de fora: já foram validados (o `traceId` só aceita UUID ou hex de 16
   a 32 caracteres) e não podem ser alterados.
6. **Garantia pelo lint.** `pino` só pode ser importado dentro de `src/logging`, e `console.*` é
   proibido (ESLint).

## Alternativas consideradas

- **Só mascaramento por expressões regulares:** não detecta nomes nem texto de conversa, e cada
  forma de chamada do pino abre uma brecha nova. Foi o que a revisão derrubou.
- **`redact` do pino por caminhos de campo:** cobre só caminhos conhecidos, não cobre texto livre
  nem interpolação.
- **Lista bloqueada (descartar chaves proibidas):** falha aberta. Qualquer chave nova e não
  prevista vazaria; a lista permitida falha fechada.

## Consequências

- Logar um campo novo exige incluí-lo na lista permitida (ou usar uma chave `...Id` com UUID ou
  hexadecimal com letra). Isso força a discussão "esse dado pode ir para o log?" no review.
- IDs sequenciais (inteiros) não aparecem no log. Todas as tabelas usam UUID v7 como chave primária
  (AGENTS.md, regras inegociáveis), então os IDs do banco passam na regra sem exceção.
- `droppedFields` mostra o que foi descartado sem expor o valor, o que ajuda a achar o uso errado.
- Diagnosticar um erro desconhecido depende da stack e do `traceId`, não da mensagem. Para ver o
  detalhe, é preciso reproduzir o erro, já que o log não tem o conteúdo.
- O texto das mensagens do próprio Nest também não vai para o log; sai só `nest.<nível>` com o
  contexto (nome da classe).
- O mascaramento final faz `JSON.parse` e `JSON.stringify` de cada linha. É irrelevante no volume
  atual; medir quando o worker entrar.

### Riscos conhecidos

- **Padrão da rota depende do Express.** O `routePatternOf` lê `req.route.path`, que o Express
  preenche quando uma rota casa. É um detalhe interno da plataforma, não uma API do Nest. Se a API
  migrar para Fastify, ou se o Express mudar esse campo, toda rota passa a aparecer como
  `unmatched`. Nada vaza, mas o log perde a rota. Mitigação: o teste e2e
  `reaproveita o x-trace-id válido e registra o padrão da rota` exige `route: '/health'` e quebra
  nesse caso. Numa troca de plataforma, ler o padrão pelos metadados do handler do Nest.
- **Contexto do traceId em rotas POST (NAN-1).** O parser de corpo pode perder o AsyncLocalStorage.
  O filtro já usa o contexto guardado por requisição; os logs dentro do handler ainda precisam do
  teste previsto para a Etapa 3.
