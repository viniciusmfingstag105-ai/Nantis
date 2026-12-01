# Catálogo de erros

Todo erro do sistema tem um código deste catálogo. O código aparece no log, no Sentry e na tela
do cliente junto com a referência (`traceId`). Novo código = nova linha aqui + entrada em
`packages/shared/src/errors.ts`.

Formato do código: `AREA_DESCRICAO` em maiúsculas.
Origem: **usuário** (entrada inválida, ação não permitida) ou **sistema** (falha nossa ou de integração).

| Código | Módulo | Causa provável | Origem | HTTP | Runbook |
| --- | --- | --- | --- | --- | --- |
| `AUTH_UNAUTHENTICATED` | auth | Sessão ausente ou expirada | usuário | 401 | — |
| `AUTH_FORBIDDEN` | auth | Papel sem permissão para a ação | usuário | 403 | — |
| `TENANT_MISMATCH` | companies | Tentativa de acessar dados de outra empresa (responde como `NOT_FOUND`, veja abaixo) | sistema | 404 | runbooks/incidente.md |
| `VALIDATION_FAILED` | shared | Entrada fora do esquema Zod | usuário | 422 | — |
| `WA_INVALID_SIGNATURE` | whatsapp | App secret errado ou requisição falsa | sistema | 401 | runbooks/whatsapp.md |
| `WA_SEND_FAILED` | whatsapp | Meta recusou ou falhou no envio | sistema | 502 | runbooks/whatsapp.md |
| `WA_OUTSIDE_WINDOW` | whatsapp | Mensagem livre fora da janela de 24 h (exige template) | sistema | 409 | runbooks/whatsapp.md |
| `WA_OPTED_OUT` | whatsapp | Contato pediu para não receber mensagens | usuário | 409 | — |
| `SCHED_SLOT_TAKEN` | scheduling | Vaga ocupada durante a reserva | usuário | 409 | runbooks/agenda.md |
| `SCHED_OUTSIDE_HOURS` | scheduling | Horário fora do expediente da unidade | usuário | 422 | — |
| `SCHED_PROCEDURE_NOT_FOUND` | scheduling | Procedimento inexistente ou inativo | usuário | 404 | — |
| `PRICE_NOT_FOUND` | pricing | Procedimento sem preço vigente | usuário | 404 | — |
| `PRICE_DISCOUNT_NEEDS_APPROVAL` | pricing | Desconto acima do limite configurado | usuário | 409 | — |
| `AI_PROVIDER_UNAVAILABLE` | ai | Provedor de IA fora do ar ou com timeout | sistema | 503 | runbooks/ia.md |
| `AI_OUTPUT_REJECTED` | ai | Resposta reprovada na validação de saída | sistema | 422 | runbooks/ia.md |
| `AI_TOOL_INPUT_INVALID` | ai | IA chamou ferramenta com entrada inválida | sistema | 422 | runbooks/ia.md |
| `USAGE_LIMIT_REACHED` | usage | Empresa atingiu o limite de tokens ou conversas | usuário | 429 | runbooks/limites.md |
| `RATE_LIMITED` | shared | Excesso de requisições ou mensagens | usuário | 429 | — |
| `NOT_FOUND` | shared | Rota ou recurso inexistente | usuário | 404 | — |
| `INTERNAL_ERROR` | shared | Erro não previsto | sistema | 500 | runbooks/incidente.md |

## Códigos que não aparecem na resposta pública

Alguns códigos revelariam informação só por aparecerem na resposta. Para eles, o catálogo
(`packages/shared/src/errors.ts`) define `publicAs`, e `AppError.toPublic` responde com o status,
o código e a mensagem do código público.

| Código real (log) | Resposta pública | Por quê |
| --- | --- | --- |
| `TENANT_MISMATCH` | `NOT_FOUND`: 404, `Recurso não encontrado.` | Não revelar que o registro existe em outra empresa |

- A resposta de `TENANT_MISMATCH` é **idêntica** à de `NOT_FOUND`. Isso é coberto por testes em
  `packages/shared` e `apps/api`.
- O log registra o código real (`code: "TENANT_MISMATCH"`), com nível `warn` e `securityEvent: true`.
  Para investigar, filtre os logs por `securityEvent` e siga o `traceId` (veja `runbooks/incidente.md`).
