import { tx } from '../db.js';
import { accountId } from '../metamodel.js';
import { upsertPhoneCallInTransaction } from './inbound.js';
import { callOriginFor } from './call-back.js';
import { rostelecomEventKey, summarizeRostelecomSession, type RostelecomCallEvent } from './rostelecom-state.js';

interface EventRow extends Omit<RostelecomCallEvent, 'occurredAt' | 'receivedAt'> {
  occurredAt: Date | string;
  receivedAt: Date | string;
}
const iso = (value: Date | string) => value instanceof Date ? value.toISOString() : new Date(value).toISOString();

/** Событие, сводка и бизнес-действие фиксируются вместе: сбой оставляет доставку доступной для повтора. */
export async function recordRostelecomEvent(event: RostelecomCallEvent): Promise<void> {
  const acc = await accountId();
  await tx(async (client) => {
    const externalId = `rostelecom:${event.domain}:${event.sessionId}`;
    await client.query('SELECT pg_advisory_xact_lock($1::int, hashtext($2))', [0x70686f6e, `${acc}:${externalId}`]);
    const inserted = await client.query(
      `INSERT INTO phone_call_events(account_id,domain,session_id,event_key,event_type,state,original_timestamp,
       occurred_at,received_at,from_number,request_number,from_pin,request_pin,disconnect_reason,recording_available)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       ON CONFLICT(account_id,domain,session_id,event_key) DO NOTHING RETURNING event_key`,
      [acc,event.domain,event.sessionId,rostelecomEventKey(event),event.type,event.state,event.originalTimestamp,
        event.occurredAt,event.receivedAt,event.fromNumber,event.requestNumber,event.fromPin ?? null,event.requestPin ?? null,
        event.disconnectReason ?? null,event.recordingAvailable],
    );
    if (!inserted.rows.length) return;
    const rows = (await client.query<EventRow>(
      `SELECT domain,session_id AS "sessionId",event_type AS type,state,original_timestamp AS "originalTimestamp",
       occurred_at AS "occurredAt",received_at AS "receivedAt",from_number AS "fromNumber",request_number AS "requestNumber",
       from_pin AS "fromPin",request_pin AS "requestPin",disconnect_reason AS "disconnectReason",recording_available AS "recordingAvailable"
       FROM phone_call_events WHERE account_id=$1 AND domain=$2 AND session_id=$3 ORDER BY occurred_at,event_key`,
      [acc,event.domain,event.sessionId],
    )).rows;
    const summary = summarizeRostelecomSession(rows.map((row) => ({ ...row,
      occurredAt: iso(row.occurredAt), receivedAt: iso(row.receivedAt),
      fromPin: row.fromPin ?? undefined, requestPin: row.requestPin ?? undefined, disconnectReason: row.disconnectReason ?? undefined,
    })));
    if (!summary?.ended || !summary.clientPhone) return;
    const label = summary.call.direction === 'incoming' ? 'Входящий звонок' : 'Исходящий звонок';
    // Исходящий, начатый из карточки, ложится в запись, из которой начат, с именем сотрудника (#290).
    const origin = summary.call.direction === 'outbound' ? await callOriginFor(client, acc, {
      domain: event.domain, sessionId: event.sessionId, phone: summary.clientPhone, startedAt: iso(rows[0]!.occurredAt),
      extension: summary.call.fromPin ?? summary.call.answeredBy?.extension ?? null,
    }) : null;
    await upsertPhoneCallInTransaction(client, acc, {
      channel: 'phone', externalId, from: { phone: summary.clientPhone },
      subject: `${label} ${summary.clientPhone}`, text: `${label} ${summary.clientPhone} завершён.`,
      call: origin ? { ...summary.call, initiatedBy: { id: origin.userId, name: origin.userName } } : summary.call,
      ...(origin ? { originRecordId: origin.recordId } : {}),
    });
  });
}
