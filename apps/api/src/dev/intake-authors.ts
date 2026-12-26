// Кто завёл входящую задачу и как разбирают задачи агентов (#379).

import { pool } from '../db.js';
import { recordReadScopeSql, type Viewer } from '../records.js';

/** Кто завёл задачу: человек, агент или интеграция GitLab (автор в ERP не найден). */
export type IntakeAuthorKind = 'person' | 'agent' | 'integration';

/** Сколько задач агента уже разобрано, сколько принято и из-за чего отклоняли. */
export interface IntakeAgentStat {
  triaged: number;
  accepted: number;
  rejected: number;
  /** Ключ причины → сколько раз отклонили с ней. */
  reasons: Record<string, number>;
}

export function authorKindOf(row: { authorUserKind: string | null; authorLogin: string | null }): IntakeAuthorKind {
  // Бот интеграции подписывает задачи GitLab, автор которых в ERP не найден:
  // человек это был или агент — по записи уже не узнать.
  if (row.authorLogin === 'gitlab-bot') return 'integration';
  return row.authorUserKind === 'agent' ? 'agent' : 'person';
}

export function labelsOf(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((l): l is string => typeof l === 'string' && l.trim() !== '').map((l) => l.trim()).slice(0, 20);
}

/**
 * Итоги разбора по каждому агенту: сколько принято и из-за чего отклоняли. Считаются по
 * всем проектам, но только по задачам, которые видит смотрящий.
 */
export async function loadAgentStats(acc: number, agentIds: number[], viewer: Viewer): Promise<Record<number, IntakeAgentStat>> {
  if (agentIds.length === 0) return {};
  const params: unknown[] = [acc, agentIds];
  const scope = recordReadScopeSql(viewer, params);
  const { rows } = await pool.query<{ authorId: number | string; state: string; code: string | null; n: number }>(
    `SELECT r.author_id AS "authorId", dis.state, dis.reject_code AS code, COUNT(*)::int AS n
       FROM dev_intake_state dis
       JOIN records r ON r.id = dis.record_id AND r.account_id = dis.account_id
      WHERE dis.account_id = $1
        AND dis.state IN ('accepted', 'rejected', 'duplicate')
        AND r.author_id = ANY($2::bigint[])
        AND r.deleted_at IS NULL
        ${scope}
      GROUP BY r.author_id, dis.state, dis.reject_code`,
    params,
  );
  const out: Record<number, IntakeAgentStat> = {};
  for (const row of rows) {
    const stat = out[Number(row.authorId)] ??= { triaged: 0, accepted: 0, rejected: 0, reasons: {} };
    const n = Number(row.n);
    stat.triaged += n;
    if (row.state === 'accepted') stat.accepted += n;
    if (row.state !== 'rejected') continue;
    stat.rejected += n;
    // Без ключа — свободный текст прежних отклонений: в «частую причину» не идёт.
    if (row.code) stat.reasons[row.code] = (stat.reasons[row.code] ?? 0) + n;
  }
  return out;
}
