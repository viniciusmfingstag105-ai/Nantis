# ADR-0001: Dois motores de IA (API para atendimento, MCP para o dono)

- Data: 2026-12-01
- Status: aceita

## Contexto

A Nantis atende leads no WhatsApp 24 horas e também oferece um assistente para o dono da clínica.
Os provedores não permitem rotear atendimento a terceiros pela assinatura pessoal do cliente,
e planos pessoais têm limites semanais que poderiam parar o atendimento.

## Decisão

- **Atendimento:** roda nas APIs da Anthropic e da OpenAI, pago pela Nantis e incluído no plano.
  Modelo barato para triagem e modelo forte para negociação e orçamento.
- **Assistente do dono:** servidor MCP da Nantis usado no Claude ou no ChatGPT do próprio cliente,
  com OAuth e as mesmas permissões do painel.

## Alternativas consideradas

- Atendimento pela assinatura do cliente (estilo OpenBot) — não permitido para terceiros e sujeito a limite semanal.
- Assistente do dono dentro do painel, pago pela Nantis — possível, mas aumenta custo e exige construir voz.

## Consequências

- Custo de tokens do atendimento é da Nantis: controle de consumo por empresa é obrigatório.
- O backend é a única fonte de regras para os dois motores.
- O servidor MCP exige OAuth 2.1 compatível e escopos por papel.
