# ADR-0002: Logger da API com lista permitida e mascaramento como última camada

- Data: 2026-12-01 (revisada em 2026-12-08)
- Status: aceita

## Contexto

A Nantis atende conversas de pacientes no WhatsApp. Um log com texto de mensagem, nome, telefone ou
CPF vira vazamento de dado de saúde (LGPD), e um log com `traceId` ou `companyId` errado quebra a
investigação de incidentes e a auditoria entre empresas.

A primeira versão do logger confiava só no mascaramento (expressões regulares sobre o objeto
logado). A primeira revisão da Etapa 0 mostrou quatro brechas nessa versão:

- interpolação `%j`, `Error` como argumento e bindings de `child()` escapavam do mascaramento;
- a mensagem de erros do Nest levava a query da URL (nomes, conteúdo) para o log;
- o mascaramento alterava traceIds válidos e quebrava a correlação;
- o payload sobrescrevia o `traceId` e o `companyId` do contexto.

A segunda versão (lista de chaves permitidas) teve mais quatro brechas na segunda revisão:

- campos permitidos aceitavam qualquer primitivo (`status: 'Paciente Maria Silva'`, `count: 11987654321`);
- `droppedFields` copiava o nome da chave descartada, que também pode vir de dado externo;
- uma mensagem de erro com várias linhas passava como frame da stack (`at Maria Silva: ...`);
- `err.name` ia direto para `errName`, inclusive objetos com `toJSON`.

A revisão final da Etapa 0 achou mais três:

- o frame da stack era registrado inteiro, com o nome da função, e o nome pode vir de dado externo
  (`({ [texto]: () => new Error() })[texto]()` gera `at Object.<texto> (...)`);
- `pickIdFields` usava `Object.entries` em `AppError.details`, o que executava getters: um getter
  que lança derrubava o filtro de exceções, e a requisição ficava sem resposta;
- `route` aceitava qualquer texto no formato de caractere de rota, então
  `route: '/patients/maria_silva'` saía inteiro no log.

A revisão seguinte achou mais duas:

- `err.stack` pode ser reescrita: um frame com caminho inventado dentro do monorepo
  (`apps/api/src/<texto>.ts:1:2`) passava, porque o caminho tinha só caracteres permitidos;
- o fallback do filtro registrava `http.filter.failed` fora do contexto de correlação: quando o
  AsyncLocalStorage se perdia, a linha saía com `traceId: null`, enquanto a resposta levava o `ref`
  do contexto da requisição.

E a última revisão, mais uma brecha e um custo:

- frames `node:` eram aceitos só pelo formato, sem verificar existência: `node:<texto>:1:2` passava;
- o teto de 15 frames limitava a saída, mas não o processamento: uma stack com milhares de caminhos
  inexistentes fazia milhares de `existsSync`.

## Decisão

O código de aplicação loga só pelo `AppLogger` (`apps/api/src/logging/logger.ts`), uma API restrita
sobre o pino. As proteções vêm da estrutura da API; o mascaramento fica como última camada.

1. **Evento fixo, sem texto livre.** `log.info|warn|debug(event, fields?)` e
   `log.error|fatal(event, err, fields?)`. O `event` vem do catálogo `events.ts`; um nome fora dele
   vira `log.unknown_event`. Não há interpolação.
2. **Validador por campo.** Cada campo permitido tem o próprio validador Zod, todos num único
   arquivo (`apps/api/src/logging/fields.ts`). Nenhum campo aceita "qualquer primitivo":

   | Campo | Validador |
   | --- | --- |
   | `status` | enum de status HTTP conhecidos |
   | `count`, `durationMs`, `attempt` | inteiro >= 0 com teto (100000, 600000 e 100) |
   | `port` | inteiro de 1 a 65535 |
   | `method` | enum de métodos HTTP |
   | `route` | `unmatched` ou um padrão do registro de rotas (abaixo) |
   | `context` | enum de nomes de classe conhecidos (Nest) |
   | `code` | enum do catálogo de erros |
   | `securityEvent` | só `true` |
   | chaves de ID registradas (`ID_FIELDS`) | UUID ou hexadecimal com letra (abaixo) |
   | `attemptedCompanyId` | UUID ou hexadecimal com letra; só no log do `TENANT_MISMATCH`, vindo de `details` |

   Valor que falha no validador é descartado. No log fica só `droppedCount` (a quantidade), nunca o
   nome da chave: nomes de propriedade também podem vir de dado externo. Com `NODE_ENV=test` ou
   `development`, campo descartado lança `LogFieldError` (sem nome nem valor na mensagem), para o
   dev perceber na hora. Em produção, só descarta. O `child()` segue a mesma regra. Código de
   infraestrutura que loga dado de tempo de execução (middleware, filtro, adaptador do Nest) valida
   antes com `validOrOmit`, para nunca lançar num caminho de erro ou num callback.

   **Chaves de ID são registradas uma a uma** em `ID_FIELDS`: `companyId`, `userId`, `contactId`,
   `conversationId`, `messageId`, `bookingId`, `slotId`, `unitId`, `professionalId`, `skillId`,
   `skillVersionId`, `issueId` e `attemptedCompanyId`. O `attemptedCompanyId` é a empresa que o
   usuário tentou acessar num `TENANT_MISMATCH`. Ele sai no log do evento de segurança, junto com
   `securityEvent: true`, mas nunca na resposta, que continua idêntica à de `NOT_FOUND`. Não há
   aceitação por padrão de nome: uma chave terminada em `Id` fora
   do registro é descartada, mesmo com valor válido, porque uma chave montada a partir de dado externo
   (ex.: `${nome}Id`) seria outro canal de vazamento. `companyId` e `userId` estão no registro para
   documentar o formato, mas sempre vêm do contexto: passados em `fields`, são descartados.

   **IDs no log são sempre UUID ou hexadecimal com letra; contagens e números vão em campos da
   lista permitida (ex.: `count`, `durationMs`).** Na prática, uma chave de ID aceita só UUID ou
   hexadecimal de 16 a 64 caracteres com ao menos uma letra a-f. Números e textos só com dígitos
   são descartados, porque um telefone ou CPF teria esse formato e, como número, nem passaria pelo
   mascaramento de texto.

   **`route` só aceita padrões registrados.** O registro (`apps/api/src/logging/route-registry.ts`)
   é montado uma vez em `createApp`, depois de `app.init()`, com o `route.path` de cada rota que o
   Nest mapeou no Express, a mesma fonte de `req.route.path`. Antes de o registro estar pronto, só
   `unmatched` passa. Um caminho real (`/patients/maria_silva`) nunca está no registro e é descartado,
   mesmo com caracteres válidos. Um padrão contém só segmentos fixos e `:parâmetros` do código, então
   um valor aceito nunca carrega dado de requisição.

   **`NODE_ENV` é obrigatório e exato.** A API não sobe se `NODE_ENV` não for exatamente
   `production`, `development` ou `test` (sem valor padrão; `prod`, `Production` e espaços extras são
   recusados). A validação fica em `apps/api/src/config/env.ts`, com teste em
   `apps/api/test/env.test.ts`. O `main.ts` passa `strict: NODE_ENV !== 'production'` ao logger a
   partir do valor já validado. Quando o Dockerfile existir em `infra/`, `NODE_ENV=production` fica
   fixo na imagem.
3. **O contexto vence.** `traceId`, `companyId` e `userId` vêm sempre do AsyncLocalStorage, em duas
   camadas: o `AppLogger` descarta essas chaves de `fields`, e o pino base usa `mixinMergeStrategy`
   para o contexto vencer o payload. O parse da linha final fica com a última ocorrência de cada
   chave, que é a do contexto, então os bindings de `child()` também perdem.
4. **Erro sem mensagem.** A mensagem pode conter URL, query, nomes ou conversa, por isso nunca vai
   para o log. De um erro saem só:
   - `errName`, se `name` for texto no formato `/^[A-Z][A-Za-z]{0,40}(Error|Exception)$/`; senão, `Error`;
   - `code`, se for `AppError`, validado contra o catálogo;
   - a stack, recortada em duas etapas. Primeiro, remove o prefixo exato `${name}: ${message}` do
     início de `err.stack` (com mensagem vazia, o prefixo é só `${name}`); se a stack não começar com
     ele, nenhuma stack é registrada. Depois, **cada frame vira só `caminho:linha:coluna`**: o local
     é lido do último `(...)` da linha (ou do que vem depois de `at`, num frame sem nome), e o caminho
     é reescrito relativo à raiz do monorepo (`apps/api/src/x.ts:12:5`).
     **O nome da função nunca é registrado**, porque pode vir de dado externo (chave computada).
     Frame sem arquivo (`<anonymous>`, `eval`), fora da raiz ou com caractere fora de
     `[A-Za-z0-9_.@+-/]` é descartado. O caminho relativo também não expõe o diretório da máquina.
     **Todo frame registrado corresponde a um arquivo existente no disco; frames `node:` e de
     arquivos inexistentes são omitidos; no máximo 50 linhas examinadas e 15 frames registrados.**
     A existência é verificada com `existsSync`, porque `err.stack` pode ser reescrita com um
     caminho inventado que carrega dado no nome. Frames `node:` não têm arquivo no disco para provar
     que são reais, então saem sempre. O resultado fica num cache por caminho absoluto (`Map`, até
     500 entradas; cheio, sai a mais antiga). O laço para ao chegar a 15 frames válidos e nunca
     passa das 50 primeiras linhas da stack, então uma stack enorme custa no máximo 50 verificações.

   `err.name`, `err.cause` e as propriedades do erro nunca são serializados. O filtro de exceções
   registra método e padrão da rota, nunca URL, query ou corpo.

   **`details` é lido sem executar código.** Só as chaves de `ID_FIELDS` são consultadas, uma a uma,
   com `Object.getOwnPropertyDescriptor`; propriedade com `get`/`set` é ignorada, e nada de
   `details` é enumerado. Tudo fica em `try/catch`: se a leitura falhar (ex.: Proxy), o log sai sem
   os IDs de `details`.

   **O `catch()` do filtro nunca lança.** O corpo inteiro fica num `try`; qualquer falha cai num
   fallback que registra `http.filter.failed` (só `errName` e frames, como qualquer erro) e responde
   `INTERNAL_ERROR` (500). Cada passo do fallback tem o próprio `try`. **O fallback usa o contexto
   inteiro da requisição**: guarda o `TraceContext` já obtido (WeakMap da requisição ou
   AsyncLocalStorage) e registra dentro de `runWithTraceContext(context, ...)`, para a linha de log
   ter o mesmo `traceId` do `ref` da resposta. Se o contexto ainda não tinha sido lido, tenta ler de
   novo em `try/catch`; se falhar, abre um contexto novo.
5. **Mascaramento como última camada.** O hook `streamWrite` do pino mascara a linha já serializada
   (telefone, e-mail, CPF, tokens, pares `senha=`/`"password":"..."` e campos com nome sensível).
   Os campos de contexto ficam de fora: já foram validados (o `traceId` só aceita UUID ou hex de 16
   a 32 caracteres) e não podem ser alterados.
6. **Garantia pelo lint.** `pino` só pode ser importado dentro de `src/logging`, e `console.*` é
   proibido (ESLint).

### Teste canário

O teste `apps/api/test/logger.leaks.test.ts` injeta `CANARY = 'CANARIO_PRIVADO_X9'` por todos os
caminhos públicos do logger e exige que o texto não apareça (sem diferenciar maiúsculas) em nenhuma
linha de saída, nem nas mensagens dos erros lançados no modo estrito. O teste roda nos dois modos (descarta e lança) e cobre:

- valor de cada campo permitido e de uma chave de ID registrada;
- nome de campo, inclusive `${CANARY}Id` com valor UUID válido (direto, em `child()` e em `details`);
- `child()` e bindings encadeados;
- `err.message` de uma e de várias linhas;
- `err.name`, inclusive com `toJSON`;
- `err.cause` e `AggregateError`;
- valor lançado que não é `Error`;
- nome de função num frame real da stack, inclusive com parênteses e caminho falso no nome;
- frame com arquivo inexistente dentro do monorepo (`apps/api/src/CANARIO_PRIVADO_X9.ts`), direto e
  por `http.filter.failed`;
- fallback do filtro fora do AsyncLocalStorage, com o contexto vindo do WeakMap da requisição;
- frame `node:CANARIO_PRIVADO_X9:1:2` inventado, direto e por `http.filter.failed`;
- `route` com caminho real (`/patients/canario_privado_x9`);
- `details` de `AppError`, pelo filtro de exceções, inclusive getter que lança (em chave qualquer e
  em chave de ID) e Proxy que lança em toda operação;
- mensagem e contexto do adaptador do Nest.

**Todo caminho público novo do logger entra nesse teste.**

## Alternativas consideradas

- **Só mascaramento por expressões regulares:** não detecta nomes nem texto de conversa, e cada
  forma de chamada do pino abre uma brecha nova. Foi o que a primeira revisão derrubou.
- **`redact` do pino por caminhos de campo:** cobre só caminhos conhecidos, não cobre texto livre
  nem interpolação.
- **Lista bloqueada (descartar chaves proibidas):** falha aberta. Qualquer chave nova e não
  prevista vazaria; a lista permitida falha fechada.
- **Lista de chaves com "qualquer primitivo" (segunda versão):** a chave era permitida, mas o valor
  não era checado. `status: 'Paciente Maria Silva'` passava. Daí o validador por campo.

## Consequências

- Logar um campo novo, inclusive um ID novo, exige incluí-lo no registro (`fields.ts`) com
  validador. Isso força a discussão "esse dado pode ir para o log?" no review.
- IDs sequenciais (inteiros) não aparecem no log. Todas as tabelas usam UUID v7 como chave primária
  (AGENTS.md, regras inegociáveis), então os IDs do banco passam na regra sem exceção.
- `droppedCount` mostra que algo foi descartado sem expor nome nem valor. Em dev e nos testes, o
  `LogFieldError` aponta o evento na hora; em produção, a contagem é o sinal.
- Diagnosticar um erro desconhecido depende da stack e do `traceId`, não da mensagem. Para ver o
  detalhe, é preciso reproduzir o erro, já que o log não tem o conteúdo.
- O texto das mensagens do próprio Nest também não vai para o log; sai só `nest.<nível>` com o
  contexto (nome da classe).
- O mascaramento final faz `JSON.parse` e `JSON.stringify` de cada linha. É irrelevante no volume
  atual; medir quando o worker entrar.

### Riscos conhecidos

- **`NODE_ENV=development` em produção por engano.** A validação recusa valores errados, mas não
  detecta um `development` válido no ambiente errado. Nesse caso, um campo inválido em código de
  aplicação lançaria erro no handler (o filtro, o middleware e o adaptador do Nest validam antes e
  nunca lançam). Mitigação: `NODE_ENV=production` fixo na imagem Docker, quando ela existir em `infra/`.

- **Padrão da rota depende do Express.** O `routePatternOf` lê `req.route.path`, que o Express
  preenche quando uma rota casa, e o registro de rotas lê `app.router.stack` do Express 5. São
  detalhes internos da plataforma, não APIs do Nest. Se a API migrar para Fastify, ou se o Express
  mudar esses campos, toda rota passa a aparecer como `unmatched` (ou é descartada). Nada vaza, mas
  o log perde a rota. Mitigação: o teste e2e
  `reaproveita o x-trace-id válido e registra o padrão da rota` exige `route: '/health'` e quebra
  nesse caso, assim como o teste e2e do registro de padrões de rota. Numa troca de plataforma, ler
  o padrão pelos metadados do handler do Nest.
- **Frames de `node_modules` mascarados.** O mascaramento final pode trocar trechos de caminhos do
  pnpm com `@` (`vitest@5.1.2_@types...`) por `***`, como se fossem e-mails. Os frames do código da
  aplicação não são afetados; o formato exato é testado direto em `describeError`.
- **Contexto do traceId em rotas POST (NAN-1).** O parser de corpo pode perder o AsyncLocalStorage.
  O filtro já usa o contexto guardado por requisição; os logs dentro do handler ainda precisam do
  teste previsto para a Etapa 3.
