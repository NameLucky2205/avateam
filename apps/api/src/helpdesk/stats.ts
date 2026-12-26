/**
 * Время реакции операторов — то, ради чего обращения рождаются в общей
 * очереди (решение владельца 12.10.2026): «смотрим, как быстро исполнитель
 * забирает обращения клиентов». Время реакции = taken_at − created_at (0128).
 *
 * Обращения из Planfix (data._planfixId) не считаются ни во времени реакции,
 * ни в очереди: поступили они не в эту очередь (аудит 16.10.2026 — одно
 * нажатие «Взять» на перенесённом обращении давало реакцию ~867 дней).
 */
import { pool } from '../db.js';

export interface OperatorReaction {
  userId: number;
  name: string;
  taken: number;
  medianSeconds: number;
  avgSeconds: number;
}

export interface QueueNow { waiting: number; oldestWaitingSeconds: number | null }

export interface HelpdeskStats { days: number; operators: OperatorReaction[]; queue: QueueNow }

const ALLOWED_DAYS = new Set([1, 7, 30, 90]);

export async function helpdeskStats(acc: number, daysRaw: number): Promise<HelpdeskStats> {
  const days = ALLOWED_DAYS.has(daysRaw) ? daysRaw : 7;
  const operators = (await pool.query(
    `SELECT r.taken_by AS "userId",
            COALESCE(NULLIF(btrim(COALESCE(u.name,'') || ' ' || COALESCE(u.surname,'')), ''), u.login) AS name,
            count(*)::int AS taken,
            round(percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM r.taken_at - r.created_at)))::int AS "medianSeconds",
            round(avg(extract(epoch FROM r.taken_at - r.created_at)))::int AS "avgSeconds"
       FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'ticket'
       JOIN users u ON u.id = r.taken_by
      WHERE r.account_id = $1 AND r.taken_at IS NOT NULL AND r.deleted_at IS NULL
        AND NOT (r.data ? '_planfixId')
        AND r.taken_at >= now() - make_interval(days => $2)
      GROUP BY r.taken_by, u.name, u.surname, u.login
      ORDER BY "medianSeconds", taken DESC`,
    [acc, days]
  )).rows.map((r: OperatorReaction & { userId: number | string }) => ({ ...r, userId: Number(r.userId) }));
  const queue = (await pool.query(
    `SELECT count(*)::int AS waiting, round(extract(epoch FROM now() - min(r.created_at)))::int AS "oldestWaitingSeconds"
       FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'ticket'
       LEFT JOIN statuses s ON s.id = r.status_id
      WHERE r.account_id = $1 AND r.deleted_at IS NULL AND (r.status_id IS NULL OR s.active)
        -- Очередь = открыто, без исполнителя и не из Planfix — то же условие, что у
        -- пресета «Очередь» в списке (filters.ts: notLegacy). Было окно «создано
        -- за 30 дней»: им отсекали перенесённые 1 432 обращения, но вместе с ними
        -- пропадало и настоящее обращение, прождавшее больше месяца, — как раз
        -- то, которое руководителю важнее всего увидеть, — а пресет его показывал.
        AND NOT (r.data ? '_planfixId')
        -- «На удаление» в очереди не ждёт: так помечается влитый дубль (GitLab #90),
        -- пресет «Очередь» его тоже не показывает (filters.ts: notDeleteRequested).
        AND r.delete_requested_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM record_assignees x WHERE x.record_id = r.id AND x.role = 'assignee')`,
    [acc]
  )).rows[0] as QueueNow;
  return { days, operators, queue };
}
