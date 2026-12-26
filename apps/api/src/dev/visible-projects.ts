// Какие из названных проектов видит человек (GitLab #386).
//
// Связь «в составе» доступа не даёт: вложенный проект может быть открыт, а его
// родитель — нет. Поэтому номер родителя, как и название, отдаётся наружу
// только после этой проверки: номер закрытого проекта тоже его выдаёт.
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { runWithActorPermissions } from '../permission-context.js';
import { recordReadScopeSql, type Viewer } from '../records.js';
import { readScopeForRecords } from './project-access.js';

/** Видимые человеку проекты из ids с названиями — постоянное число запросов на весь список. */
export async function visibleProjectTitles(viewer: Viewer, ids: Iterable<number | null | undefined>): Promise<Map<number, string>> {
  const wanted = [...new Set(ids)].filter((id): id is number => id != null);
  if (!wanted.length) return new Map();
  return runWithActorPermissions(viewer.userId, async () => {
    const params: unknown[] = [await accountId(), wanted];
    const scope = recordReadScopeSql(viewer, params, await readScopeForRecords(viewer, wanted));
    const { rows } = await pool.query<{ id: string; title: string }>(
      `SELECT r.id, r.title FROM records r JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'project'
        WHERE r.account_id = $1 AND r.id = ANY($2::bigint[]) AND r.deleted_at IS NULL ${scope}`, params);
    return new Map(rows.map((row) => [Number(row.id), row.title]));
  });
}

/** То же без названий. */
export async function visibleProjectsAmong(viewer: Viewer, ids: Iterable<number | null | undefined>): Promise<Set<number>> {
  return new Set((await visibleProjectTitles(viewer, ids)).keys());
}

/** Видимые человеку контрагенты или контакты из ids с названиями (GitLab #372). */
export async function visibleCounterpartyTitles(viewer: Viewer, ids: Iterable<number | null | undefined>): Promise<Map<number, string>> {
  const wanted = [...new Set(ids)].filter((id): id is number => id != null);
  if (!wanted.length) return new Map();
  return runWithActorPermissions(viewer.userId, async () => {
    const params: unknown[] = [await accountId(), wanted];
    const scope = recordReadScopeSql(viewer, params, await readScopeForRecords(viewer, wanted));
    const { rows } = await pool.query<{ id: string; title: string }>(
      `SELECT r.id, r.title FROM records r JOIN object_types ot ON ot.id = r.object_type_id AND ot.key IN ('counterparty', 'contact')
        WHERE r.account_id = $1 AND r.id = ANY($2::bigint[]) AND r.deleted_at IS NULL ${scope}`, params);
    return new Map(rows.map((row) => [Number(row.id), row.title]));
  });
}
