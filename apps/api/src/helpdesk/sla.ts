/**
 * Срок SLA обращения по уровню клиента и рабочему времени (shared/sla.ts).
 *
 * Общий механизм (records.ts) ставит срок = вход в статус + лимит статуса,
 * круглосуточно. Для обращения поверх него: лимит уровня клиента из настройки
 * helpdesk.sla, отсчёт только в рабочие часы. Не настроено — срок тот же, что
 * дал общий механизм (лимит статуса, круглосуточно).
 */
import type pg from 'pg';
import { addWorkingMinutes, parseSlaSettings, slaSettingsError, slaMinutes, type SlaSettings, type TicketSlaStatus } from '@avateam/shared';
import { type Db } from '../db.js';
import { saveAccountSetting } from '../account-settings-audit.js';
import { getRoutingSettings } from './routing.js';

export const SLA_KEY = 'helpdesk.sla';

/** Тот же порядок, что у initialStatusId при приёме письма. Начальный статус выбирает аккаунт. */
export async function getTicketSlaStatuses(db: Db, acc: number): Promise<TicketSlaStatus[]> {
  const { rows } = await db.query<TicketSlaStatus>(
    `SELECT s.key, s.name, s.time_limit_minutes AS minutes
       FROM object_types ot JOIN statuses s ON s.status_set_id = ot.status_set_id
      WHERE ot.account_id = $1 AND ot.key = 'ticket'
      ORDER BY s.is_initial DESC, s.position, s.id`, [acc]);
  return rows;
}

export async function getSlaSettings(db: Db, acc: number): Promise<SlaSettings> {
  const row = (await db.query('SELECT value FROM account_settings WHERE account_id=$1 AND key=$2', [acc, SLA_KEY]))
    .rows[0] as { value: unknown } | undefined;
  return parseSlaSettings(row?.value);
}

export async function saveSlaSettings(acc: number, raw: unknown): Promise<SlaSettings> {
  const error = slaSettingsError(raw);
  if (error) throw Object.assign(new Error(error), { status: 400 });
  const settings = parseSlaSettings(raw);
  await saveAccountSetting(acc, SLA_KEY, settings);
  return settings;
}

interface TicketSlaRow {
  typeKey: string;
  statusKey: string | null;
  limit: number | null;
  since: Date;
  level: string | null;
  pausedAt?: Date | string | null;
}

/** Пересчитать срок SLA обращения; не обращение или на паузе (waiting) — ничего не делает. */
export async function applyTicketDeadline(c: pg.PoolClient, acc: number, recordId: number, settings?: SlaSettings): Promise<void> {
  const row = (await c.query(
    `SELECT ot.key AS "typeKey", s.key AS "statusKey", s.time_limit_minutes AS "limit",
            r.status_since AS since, r.data->>'slaLevel' AS level, r.sla_paused_at AS "pausedAt"
       FROM records r JOIN object_types ot ON ot.id = r.object_type_id
       LEFT JOIN statuses s ON s.id = r.status_id
      WHERE r.id = $1 AND r.account_id = $2`, [recordId, acc])).rows[0] as TicketSlaRow | undefined;
  if (!row || row.typeKey !== 'ticket' || !row.statusKey) return;
  if (row.statusKey === 'waiting' || row.pausedAt != null) return;
  const conf = settings ?? await getSlaSettings(c, acc);
  const minutes = slaMinutes(conf, row.level, row.statusKey, row.limit);
  const deadline = minutes == null ? null : addWorkingMinutes(new Date(row.since).toISOString(), minutes, conf.schedule);
  const routing = await getRoutingSettings(c, acc);
  const warning = minutes == null || !routing.warningMinutes ? null
    : addWorkingMinutes(new Date(row.since).toISOString(), Math.max(0, minutes - routing.warningMinutes), conf.schedule);
  await c.query('UPDATE records SET sla_deadline_at = $2, sla_warning_at=$3 WHERE id = $1', [recordId, deadline, warning]);
}
