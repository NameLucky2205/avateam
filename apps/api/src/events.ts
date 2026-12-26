import type pg from 'pg';
import { getWorkflowCascadeDepth } from './workflows/cascade.js';
import type { DomainEventType } from '@avateam/shared';

/**
 * Записывает доменное событие + строку outbox В ТОЙ ЖЕ транзакции, что и мутация.
 * Тихий исторический импорт сохраняет событие в аудите без запуска автоматизаций.
 */
export async function emit(
  client: pg.PoolClient,
  e: {
    accountId: number;
    aggregateType: 'record' | 'action';
    aggregateId: number;
    type: DomainEventType;
    payload?: Record<string, unknown>;
    actorId?: number | null;
  },
  delivery: 'deliver' | 'audit-only' = 'deliver',
): Promise<number> {
  // Событие может забрать другой воркер или тот же процесс после перезапуска.
  const depth = getWorkflowCascadeDepth();
  const payload = depth > 0 ? { ...e.payload, _workflowDepth: depth } : e.payload ?? {};
  const ev = await client.query(
    `INSERT INTO domain_events (account_id, aggregate_type, aggregate_id, type, payload, actor_id)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [e.accountId, e.aggregateType, e.aggregateId, e.type, JSON.stringify(payload), e.actorId ?? null]
  );
  const eventId = ev.rows[0].id as number;
  if (delivery === 'deliver') await client.query('INSERT INTO outbox (event_id) VALUES ($1)', [eventId]);
  return eventId;
}
