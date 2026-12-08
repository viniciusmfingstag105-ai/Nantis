export const REDACTED = '[REDACTED]';

const MAX_DEPTH = 8;

// Campos cujo valor é sempre escondido, qualquer que seja o conteúdo.
const SENSITIVE_KEY =
  /pass(word)?|senha|secret|token|authorization|cookie|api[-_]?key|cpf|phone|telefone|celular|whatsapp|e-?mail/i;

// Ordem importa: tokens e CPF antes de telefone, para 11 dígitos soltos virarem CPF mascarado
// (mais conservador: não revela nenhum dígito).
const PATTERNS: readonly [RegExp, (match: string, ...groups: string[]) => string][] = [
  [/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, () => REDACTED],
  [/\bBearer\s+[\w.~+/=-]+/gi, () => `Bearer ${REDACTED}`],
  [/\b(?:sk|pk|rk)[-_][\w-]{16,}/g, () => REDACTED],
  [/\bEAA[A-Za-z0-9]{20,}/g, () => REDACTED],
  // Pares chave/valor em texto: `senha=x`, `token: x` e JSON embutido (`"phone":"+55 ..."`, vindo de %j).
  // `authorization` fica de fora: o valor "Bearer ..." já foi tratado acima.
  [
    /\b(pass(?:word)?|senha|secret|token|api[-_]?key|cookie|cpf|phone|telefone|celular|e-?mail)(["']?\s*[=:]\s*)(?:"[^"]*"|'[^']*'|[^\s,;&}"']+)/gi,
    (_m, key = '', separator = '') => `${key}${separator}${REDACTED}`,
  ],
  [/([\w.%+-])[\w.%+-]*@([\w-]+(?:\.[\w-]+)+)/g, (_m, first = '', domain = '') => `${first}***@${domain}`],
  [/(?<![\w.-])\d{3}\.\d{3}\.\d{3}-\d{2}(?![\w-])/g, () => '***.***.***-**'],
  [/(?<![\w.-])\d{11}(?![\w-])/g, () => '***.***.***-**'],
  [
    /(?<![\w.-])(?:\+?55[\s.-]?)?\(?\d{2}\)?[\s.-]?9?\d{4}[\s.-]?\d{4}(?![\w-])/g,
    (match) => `***${match.replace(/\D/g, '').slice(-4)}`,
  ],
];

/**
 * Mascara dados pessoais e credenciais dentro de um texto.
 *
 * Regras: telefone mantém só os 4 últimos dígitos; e-mail mantém a 1ª letra e o domínio;
 * CPF (com ou sem pontuação) e tokens (JWT, Bearer, chaves sk-/pk-, tokens da Meta) somem por inteiro.
 * Segurança: na dúvida entre CPF e telefone (11 dígitos soltos), esconde tudo.
 * Idempotência: aplicar duas vezes dá o mesmo resultado.
 *
 * @param text texto livre (mensagem de log, mensagem de erro)
 * @returns o texto com os dados sensíveis mascarados
 */
export function maskText(text: string): string {
  return PATTERNS.reduce((acc, [pattern, replace]) => acc.replace(pattern, replace), text);
}

/**
 * Mascara recursivamente um valor qualquer antes de ir para o log.
 *
 * Regras: campos com nome sensível (senha, token, cpf, telefone, e-mail...) viram `[REDACTED]`;
 * textos passam por `maskText`; `Error` vira `{ type, message, stack }` mascarado.
 * Segurança: referências circulares viram `[Circular]` e a profundidade é limitada, para o log
 * nunca travar nem estourar.
 * Idempotência: aplicar duas vezes dá o mesmo resultado.
 *
 * @param value qualquer valor (objeto do log, detalhes de erro)
 * @returns uma cópia mascarada; o valor original não é alterado
 */
export function maskValue(value: unknown): unknown {
  return maskRecursive(value, 0, new WeakSet());
}

function maskRecursive(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (typeof value === 'string') return maskText(value);
  if (typeof value !== 'object' || value === null) return value;
  if (seen.has(value)) return '[Circular]';
  if (depth >= MAX_DEPTH) return '[MaxDepth]';
  seen.add(value);

  if (value instanceof Error) {
    return {
      type: value.name,
      message: maskText(value.message),
      ...(value.stack === undefined ? {} : { stack: maskText(value.stack) }),
    };
  }
  if (Array.isArray(value)) return value.map((item: unknown) => maskRecursive(item, depth + 1, seen));

  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = SENSITIVE_KEY.test(key) ? REDACTED : maskRecursive(item, depth + 1, seen);
  }
  return out;
}
