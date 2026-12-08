import { ErrorCodes } from '@nantis/shared';
import type { ErrorCode } from '@nantis/shared';
import { z } from 'zod';

import { CONTEXT_KEYS } from './pino.js';
import { isRegisteredRoutePattern } from './route-registry.js';

/**
 * Registro único de campos de log: cada campo permitido tem o próprio validador Zod.
 *
 * Regras: nenhum campo aceita "qualquer primitivo". Valor que falha no validador é descartado.
 * Campo novo = nova entrada aqui, com o validador mais estreito possível (enum, faixa, regex).
 * Segurança: é a lista permitida do log (AGENTS.md, regras 11 e 12; ADR-0002).
 */

export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const;

export const HTTP_STATUSES = [
  200, 201, 202, 204, 301, 302, 304, 400, 401, 403, 404, 405, 409, 413, 415, 422, 429, 500, 502, 503, 504,
] as const;

/** Contextos (nomes de classe) que o Nest e a aplicação usam no logger. */
export const LOG_CONTEXTS = [
  'NestFactory',
  'NestApplication',
  'NestApplicationContext',
  'InstanceLoader',
  'RoutesResolver',
  'RouterExplorer',
  'RouterExceptionFilters',
  'RouterResponseController',
  'ExceptionsHandler',
  'ExceptionHandler',
  'MiddlewareModule',
  'PackageLoader',
  'LegacyRouteConverter',
  'LazyModuleLoader',
  'InstanceWrapper',
  'InjectorLogger',
] as const;

const ERROR_CODES = Object.keys(ErrorCodes) as [ErrorCode, ...ErrorCode[]];

const nonNegativeInt = (max: number) => z.number().int().min(0).max(max);

/**
 * Valor de uma chave de ID: UUID (as chaves primárias são UUID v7) ou hexadecimal de 16 a 64
 * caracteres com ao menos uma letra. Números e textos só com dígitos ficam de fora: um telefone ou
 * CPF teria esse formato.
 */
export const idValueSchema = z.union([
  z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i),
  z.string().regex(/^(?=[0-9a-f]*[a-f])[0-9a-f]{16,64}$/i),
]);

/**
 * Chaves de ID aceitas no log, uma a uma. Não há aceitação por padrão de nome (`...Id`): uma chave
 * montada a partir de dado externo (ex.: `${nome}Id`) seria outro canal de vazamento.
 * companyId e userId estão aqui para documentar o formato, mas sempre vêm do contexto: passados em
 * `fields`, são descartados.
 */
export const ID_FIELDS = [
  'companyId',
  'userId',
  'contactId',
  'conversationId',
  'messageId',
  'bookingId',
  'slotId',
  'unitId',
  'professionalId',
  'skillId',
  'skillVersionId',
  'issueId',
  // Empresa que o usuário tentou acessar num TENANT_MISMATCH (evento de segurança). Vem de
  // AppError.details; a empresa do usuário autenticado continua sendo o companyId do contexto.
  'attemptedCompanyId',
] as const;

export type IdField = (typeof ID_FIELDS)[number];

const ID_SCHEMAS = Object.fromEntries(ID_FIELDS.map((key) => [key, idValueSchema])) as {
  readonly [K in IdField]: typeof idValueSchema;
};

export const FIELD_SCHEMAS = {
  code: z.enum(ERROR_CODES),
  status: z.literal(HTTP_STATUSES),
  method: z.enum(HTTP_METHODS),
  // Só padrões do registro montado com as rotas do Nest (route-registry.ts), nunca um caminho real.
  route: z.union([z.literal('unmatched'), z.string().refine(isRegisteredRoutePattern)]),
  durationMs: nonNegativeInt(600_000),
  count: nonNegativeInt(100_000),
  attempt: nonNegativeInt(100),
  port: z.number().int().min(1).max(65_535),
  securityEvent: z.literal(true),
  context: z.enum(LOG_CONTEXTS),
  ...ID_SCHEMAS,
} as const;

export type FieldName = keyof typeof FIELD_SCHEMAS;

/** Campos aceitos pelo AppLogger: exatamente as chaves do registro, com os tipos dos validadores. */
export type LogFields = { readonly [K in FieldName]?: z.infer<(typeof FIELD_SCHEMAS)[K]> };

const CONTEXT: ReadonlySet<string> = new Set(CONTEXT_KEYS);

function schemaFor(key: string): z.ZodType | undefined {
  if (CONTEXT.has(key) || !Object.hasOwn(FIELD_SCHEMAS, key)) return undefined;
  return FIELD_SCHEMAS[key as FieldName];
}

/**
 * Valida campos de log contra o registro.
 *
 * Regras: valor `undefined` é ignorado (campo opcional ausente). Chave fora do registro, chave de
 * contexto ou valor que falha no validador é descartado e só entra na contagem.
 * Segurança: nunca devolve o nome nem o valor do que foi descartado; nomes de chave também podem vir
 * de dado externo.
 *
 * @param fields campos recebidos (podem vir de código não tipado)
 * @returns os campos aceitos e quantos foram descartados
 */
export function validateFields(fields: Readonly<Record<string, unknown>> | undefined): {
  accepted: Record<string, unknown>;
  droppedCount: number;
} {
  const accepted: Record<string, unknown> = {};
  let droppedCount = 0;
  if (fields === undefined) return { accepted, droppedCount };
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    const parsed = schemaFor(key)?.safeParse(value);
    if (parsed?.success) accepted[key] = parsed.data;
    else droppedCount += 1;
  }
  return { accepted, droppedCount };
}

/**
 * Devolve o valor se ele passar no validador do campo; senão, `undefined` (campo omitido).
 *
 * Regras: para código de infraestrutura que loga dado de tempo de execução (método e status HTTP,
 * rota, contexto do Nest) sem disparar o erro do modo estrito.
 *
 * @param key nome do campo no registro
 * @param value valor bruto
 * @returns o valor validado, ou `undefined`
 */
export function validOrOmit<K extends FieldName>(
  key: K,
  value: unknown,
): z.infer<(typeof FIELD_SCHEMAS)[K]> | undefined {
  const parsed = FIELD_SCHEMAS[key].safeParse(value);
  return parsed.success ? (parsed.data as z.infer<(typeof FIELD_SCHEMAS)[K]>) : undefined;
}

/**
 * Valor de uma propriedade própria de dado, sem executar getter nem setter.
 *
 * Segurança: lê pelo descritor (`Object.getOwnPropertyDescriptor`); propriedade com get/set é
 * ignorada. Pode lançar se `record` for um Proxy: quem chama protege com try/catch.
 *
 * @param record objeto de origem
 * @param key nome da propriedade
 * @returns o valor, ou `undefined` se não for propriedade própria de dado
 */
export function ownDataValue(record: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(record, key);
  if (!descriptor || descriptor.get !== undefined || descriptor.set !== undefined) return undefined;
  return descriptor.value;
}

/**
 * Seleciona só as chaves de ID do registro (ID_FIELDS) com valor de ID válido, em silêncio.
 *
 * Regras: para `details` de AppError no filtro de exceções, que nunca pode falhar. Lê só as chaves
 * de ID_FIELDS, e só se forem propriedades próprias de dado; o resto de `details` (inclusive chaves
 * `...Id` fora do registro) nem é lido. Qualquer falha (ex.: Proxy) resulta em `{}`.
 * Segurança: nenhum getter ou setter de `details` é executado; nada de `details` é enumerado.
 *
 * @param record dados arbitrários
 * @returns só os pares de ID registrados e válidos (vazio se a leitura falhar)
 */
export function pickIdFields(record: unknown): LogFields {
  if (typeof record !== 'object' || record === null) return {};
  try {
    const out: Partial<Record<IdField, string>> = {};
    for (const key of ID_FIELDS) {
      if (CONTEXT.has(key)) continue;
      const parsed = idValueSchema.safeParse(ownDataValue(record, key));
      if (parsed.success) out[key] = parsed.data;
    }
    return out;
  } catch {
    return {};
  }
}
