/**
 * Catálogo de eventos de log. O `event` de toda linha é um destes nomes fixos, nunca texto livre.
 *
 * Regras: novo evento = nova entrada aqui, no formato `area.objeto.acao`.
 */
export const LOG_EVENTS = [
  'app.started',
  'http.request.completed',
  'http.request.failed',
  'http.filter.failed',
  'nest.log',
  'nest.error',
  'nest.warn',
  'nest.debug',
  'nest.verbose',
  'nest.fatal',
  'log.unknown_event',
] as const;

export type LogEvent = (typeof LOG_EVENTS)[number];

const KNOWN_EVENTS: ReadonlySet<string> = new Set(LOG_EVENTS);

/**
 * Confere em tempo de execução se o evento é do catálogo (os tipos somem no JavaScript).
 *
 * @param event valor recebido
 * @returns o próprio evento, ou `log.unknown_event` se não estiver no catálogo
 */
export function toKnownEvent(event: string): LogEvent {
  return KNOWN_EVENTS.has(event) ? (event as LogEvent) : 'log.unknown_event';
}
