/**
 * Эскалация обращения, которое так никто и не взял.
 *
 * Было (жучок №208, перепроверка №131): при просрочке SLA обращения без
 * исполнителя линия получала одно уведомление — и всё. Обращение #60627
 * (Netcraft) лежало «В очереди 4 дн 7 ч» с «Ответить до 15.10.2026 01:32 —
 * просрочено»: ни исполнителя, ни эскалации, ни следа в ленте.
 *
 * Стало: о просрочке, как и раньше, узнаёт линия (worker.ts, slaTick), и в тот
 * же момент назначается срок эскалации — ещё один срок SLA того же статуса, в
 * рабочем времени из «Настройки → Обращения → SLA». Если и к нему обращение
 * ничьё и открыто, о нём узнают руководители — владелец и администраторы-люди
 * (те же, кому «Статистика» обращений), один раз; в ленте остаётся запись, кому
 * сообщено. Руководителей нет — ещё раз линия: молча не теряем.
 *
 * Автоназначения здесь нет намеренно: отдавать обращения по нагрузке включает
 * тумблер «Распределять автоматически» (решение владельца 12.10.2026 — от того,
 * кто сколько взял сам, зависит фонд оплаты труда), а «ответственного» сверх
 * ролей и состава линии в данных нет — выдумывать его нельзя.
 */
import type pg from 'pg';
import { addWorkingMinutes, slaMinutes, type SlaSchedule } from '@avateam/shared';
import { bypassQuery, runWithAccount, tx, type Db } from '../db.js';
import { log } from '../logger.js';
import { notifyMany } from '../notifications.js';
import { lineOperators, OPERATOR_SQL } from './operators.js';
import { getSlaSettings } from './sla.js';

const lg = log('sla');

const ESCALATION_BATCH_LIMIT = 100;

// ─── Правила (без базы) ──────────────────────────────────────────────────────

/** Когда сообщить руководителю: тот же срок SLA ещё раз от момента просрочки; null — не от чего считать. */
export function escalationAt(breachedAt: string, minutes: number | null, schedule: SlaSchedule | null): string | null {
  if (minutes == null || minutes <= 0) return null;
  if (!Number.isFinite(Date.parse(breachedAt))) return null;
  return addWorkingMinutes(breachedAt, minutes, schedule);
}

export type EscalationTarget = { to: 'supervisors' | 'line'; ids: number[] };

/** Руководители, а если их нет — снова линия. */
export function escalationRecipients(supervisors: readonly number[], line: readonly number[]): EscalationTarget {
  return supervisors.length ? { to: 'supervisors', ids: [...supervisors] } : { to: 'line', ids: [...line] };
}

export function escalationText(recordId: number, title: string): string {
  return `Обращение №${recordId} никто не взял и после напоминания линии — клиент ждёт ответа: «${title}»`;
}

const NOTE_HEAD = 'срок ответа прошёл, обращение никто не взял';

/** Запись в ленте обращения: кому сообщено. */
export function escalationNote(names: readonly string[], to: EscalationTarget['to']): string {
  if (!names.length) return `${NOTE_HEAD} — сообщить некому`;
  const list = names.join(', ');
  return to === 'supervisors'
    ? `${NOTE_HEAD} — сообщено руководителям: ${list}`
    : `${NOTE_HEAD} — руководителей нет, ещё раз сообщено линии: ${list}`;
}

// ─── База ────────────────────────────────────────────────────────────────────

/** Руководители поддержки: владелец и администраторы — живые люди, не агенты ИИ и не внешние учётки. */
export async function supervisorIds(db: Db, acc: number): Promise<number[]> {
  return (await db.query(
    `SELECT u.id FROM users u
      WHERE u.account_id = $1 AND u.role IN ('owner', 'admin') AND ${OPERATOR_SQL}
      ORDER BY u.id`, [acc]
  )).rows.map((r: { id: number | string }) => Number(r.id));
}

async function displayNames(db: Db, ids: readonly number[]): Promise<string[]> {
  if (!ids.length) return [];
  return (await db.query(
    `SELECT COALESCE(NULLIF(btrim(COALESCE(name,'') || ' ' || COALESCE(surname,'')), ''), login) AS name
       FROM users WHERE id = ANY($1::bigint[]) ORDER BY id`, [ids]
  )).rows.map((r: { name: string }) => r.name);
}

interface SlaRow { statusKey: string | null; limit: number | null; level: string | null }

/**
 * Назначить срок эскалации просроченному обращению без исполнителя. Зовёт
 * slaTick в транзакции, где сообщает линии. Прежняя эскалация сбрасывается:
 * после новой смены статуса и новой просрочки руководитель снова узнает.
 */
export async function scheduleEscalation(c: pg.PoolClient, acc: number, recordId: number, breachedAt: Date): Promise<string | null> {
  const row = (await c.query(
    `SELECT s.key AS "statusKey", s.time_limit_minutes AS "limit", r.data->>'slaLevel' AS level
       FROM records r LEFT JOIN statuses s ON s.id = r.status_id WHERE r.id = $1`, [recordId]
  )).rows[0] as SlaRow | undefined;
  const settings = await getSlaSettings(c, acc);
  const minutes = row?.statusKey ? slaMinutes(settings, row.level, row.statusKey, row.limit) : null;
  const at = escalationAt(breachedAt.toISOString(), minutes, settings.schedule);
  await c.query('UPDATE records SET sla_escalate_at = $2, sla_escalated_at = NULL WHERE id = $1', [recordId, at]);
  return at;
}

interface DueRow { id: number; account_id: number; title: string }

interface EscalationState {
  due: boolean; notified: boolean; alive: boolean; open: boolean; typeKey: string; assigned: boolean; legacy: boolean;
}

/** Одна эскалация под блокировкой строки: всё перепроверяется — обращение могли взять минуту назад. */
async function escalateOne(rec: DueRow): Promise<boolean> {
  const acc = Number(rec.account_id);
  const id = Number(rec.id);
  return tx(async (c) => {
    const state = (await c.query(
      `SELECT r.sla_escalate_at <= now() AS due, r.sla_notified_at IS NOT NULL AS notified,
              -- «На удаление» — тоже не живое: так помечается влитый дубль (GitLab #90).
              (r.deleted_at IS NULL AND r.delete_requested_at IS NULL) AS alive,
              COALESCE(s.active, false) AS open, ot.key AS "typeKey",
              (r.data ? '_planfixId') AS legacy,
              EXISTS (SELECT 1 FROM record_assignees x WHERE x.record_id = r.id AND x.role = 'assignee') AS assigned
         FROM records r JOIN object_types ot ON ot.id = r.object_type_id
         LEFT JOIN statuses s ON s.id = r.status_id
        WHERE r.id = $1 FOR UPDATE OF r`, [id]
    )).rows[0] as EscalationState | undefined;
    if (!state?.due) return false;
    await c.query('UPDATE records SET sla_escalate_at = NULL WHERE id = $1', [id]);
    // Взяли, закрыли, удалили (или поставили на удаление) или статус сменился
    // (сброс sla_notified_at) — эскалировать нечего.
    // Перенесённое из Planfix в очередь не поступало (helpdesk/queue.ts) — и эскалировать его некуда.
    if (state.typeKey !== 'ticket' || !state.alive || !state.open || state.assigned || !state.notified || state.legacy) {
      return false;
    }

    const target = escalationRecipients(await supervisorIds(c, acc), await lineOperators(c, acc, id));
    if (!target.ids.length) lg.warn({ recordId: id }, 'эскалацию некому сообщить: нет руководителей и линии');
    await notifyMany(acc, target.ids, 'sla', escalationText(id, rec.title), id, c);
    await c.query(
      `INSERT INTO record_actions (record_id, author_id, type, text, payload) VALUES ($1, NULL, 'system', $2, $3::jsonb)`,
      [id, escalationNote(await displayNames(c, target.ids), target.to),
        JSON.stringify({ kind: 'sla_escalation', to: target.to, userIds: target.ids })]);
    await c.query('UPDATE records SET sla_escalated_at = now() WHERE id = $1', [id]);
    return true;
  });
}

/**
 * Проход эскалаций: обращения, у которых наступил sla_escalate_at. Опрос по
 * всем аккаунтам (bypass), каждая эскалация — в контексте своего аккаунта.
 * Сбой одной не останавливает остальные и не роняет воркер.
 */
export async function escalationTick(): Promise<number> {
  const due = (await bypassQuery(
    `SELECT r.id, r.account_id, r.title FROM records r
      WHERE r.sla_escalate_at IS NOT NULL AND r.sla_escalate_at <= now()
      ORDER BY r.sla_escalate_at LIMIT $1`, [ESCALATION_BATCH_LIMIT]
  )).rows as DueRow[];
  let fired = 0;
  for (const rec of due) {
    try {
      if (await runWithAccount(Number(rec.account_id), () => escalateOne(rec))) fired += 1;
    } catch (err) {
      lg.error({ err, recordId: rec.id }, 'эскалация не прошла');
    }
  }
  if (fired) lg.info(`${fired} обращений эскалировано руководителям`);
  return fired;
}
