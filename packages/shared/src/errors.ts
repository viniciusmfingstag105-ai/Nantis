/**
 * Catálogo de códigos de erro da Nantis.
 *
 * Regras: todo erro lançado pelo sistema usa um destes códigos. Novo código = nova
 * entrada aqui + nova linha em docs/errors.md (o CI pode verificar os dois juntos).
 * Segurança: a mensagem pública nunca inclui dados pessoais, IDs internos ou detalhes
 * de outra empresa; detalhes técnicos ficam só no log, ligados pelo traceId.
 * @see docs/errors.md
 */
export const ErrorCodes = {
  AUTH_UNAUTHENTICATED: { http: 401, origin: 'user', message: 'Sessão expirada. Entre novamente.' },
  AUTH_FORBIDDEN: { http: 403, origin: 'user', message: 'Você não tem permissão para esta ação.' },
  // SECURITY: a resposta pública é idêntica à de NOT_FOUND (status, código e mensagem), para não
  // revelar que o recurso existe em outra empresa. O código real fica só no log (securityEvent).
  TENANT_MISMATCH: { http: 404, origin: 'system', message: 'Registro não encontrado.', publicAs: 'NOT_FOUND' },
  VALIDATION_FAILED: { http: 422, origin: 'user', message: 'Dados inválidos.' },
  WA_INVALID_SIGNATURE: { http: 401, origin: 'system', message: 'Requisição não autorizada.' },
  WA_SEND_FAILED: { http: 502, origin: 'system', message: 'Não foi possível enviar a mensagem.' },
  WA_OUTSIDE_WINDOW: { http: 409, origin: 'system', message: 'Fora da janela de 24 horas; use um modelo aprovado.' },
  WA_OPTED_OUT: { http: 409, origin: 'user', message: 'Este contato pediu para não receber mensagens.' },
  SCHED_SLOT_TAKEN: { http: 409, origin: 'user', message: 'Este horário acabou de ser ocupado.' },
  SCHED_OUTSIDE_HOURS: { http: 422, origin: 'user', message: 'Horário fora do expediente da unidade.' },
  SCHED_PROCEDURE_NOT_FOUND: { http: 404, origin: 'user', message: 'Procedimento não encontrado.' },
  PRICE_NOT_FOUND: { http: 404, origin: 'user', message: 'Procedimento sem preço cadastrado.' },
  PRICE_DISCOUNT_NEEDS_APPROVAL: { http: 409, origin: 'user', message: 'Desconto aguardando aprovação.' },
  AI_PROVIDER_UNAVAILABLE: { http: 503, origin: 'system', message: 'Assistente indisponível; a equipe foi avisada.' },
  AI_OUTPUT_REJECTED: { http: 422, origin: 'system', message: 'Resposta enviada para revisão da equipe.' },
  AI_TOOL_INPUT_INVALID: { http: 422, origin: 'system', message: 'Não foi possível concluir a ação.' },
  USAGE_LIMIT_REACHED: { http: 429, origin: 'user', message: 'Limite do plano atingido.' },
  RATE_LIMITED: { http: 429, origin: 'user', message: 'Muitas requisições. Tente em instantes.' },
  NOT_FOUND: { http: 404, origin: 'user', message: 'Recurso não encontrado.' },
  INTERNAL_ERROR: { http: 500, origin: 'system', message: 'Erro inesperado.' },
} as const;

export type ErrorCode = keyof typeof ErrorCodes;

/**
 * Erro de aplicação com código do catálogo.
 *
 * Regras: `details` vai só para o log (nunca para a resposta pública).
 * Uso: throw new AppError('SCHED_SLOT_TAKEN', { slotId })
 */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly http: number;
  readonly details?: Record<string, unknown>;

  constructor(code: ErrorCode, details?: Record<string, unknown>) {
    super(ErrorCodes[code].message);
    this.name = 'AppError';
    this.code = code;
    this.http = ErrorCodes[code].http;
    this.details = details;
  }

  /**
   * Corpo público da resposta: mensagem, código e referência para o suporte.
   *
   * Segurança: códigos com `publicAs` no catálogo (ex.: TENANT_MISMATCH) respondem com o código e a
   * mensagem do código público, para a resposta não revelar o motivo real.
   */
  toPublic(traceId: string) {
    const definition = ErrorCodes[this.code];
    const publicCode: ErrorCode = 'publicAs' in definition ? definition.publicAs : this.code;
    return { error: publicCode, message: ErrorCodes[publicCode].message, ref: traceId.slice(0, 6) };
  }
}
