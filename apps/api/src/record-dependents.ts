import { pool } from './db.js';
import { accountId } from './metamodel.js';
import { readScopeOf } from './dev/project-access.js';
import { getRecord, recordReadScopeSql, type Viewer } from './records.js';
import { withRecordActor } from './records/scope.js';

/**
 * Что ссылается на запись — для подтверждения «На удаление» и «Удалить».
 *
 * Было (GitLab #103): контрагент со сделкой и контактом ставился «На
 * удаление» с текстом «Затронет: только эта запись» — о связанных ни слова, а
 * после окончательного удаления (зачистка Корзины, worker.ts) у сделки молча
 * обнуляется контрагент. Теперь подтверждение называет, что затронет.
 *
 * Считаются только записи, которые человек видит (recordReadScopeSql): чужие
 * названия в подтверждении — та же утечка, что в списке.
 */

export type DependentRelation = 'counterparty' | 'parent' | 'project' | 'link';

export interface DependentGroup {
  relation: DependentRelation;
  typeKey: string;
  typeName: string;
  count: number;
  /** Несколько последних — чтобы назвать их по номеру и имени. */
  samples: Array<{ id: number; title: string }>;
}

export interface RecordDependents {
  total: number;
  groups: DependentGroup[];
}

/** Сколько записей группы назвать по имени. */
const SAMPLES_PER_GROUP = 3;

/** Порядок групп в ответе: от самой «сильной» связи к слабой. */
const RELATION_ORDER: readonly DependentRelation[] = ['counterparty', 'parent', 'project', 'link'];

const fail = (status: number, message: string): Error => Object.assign(new Error(message), { status });

/** Выборка записей, ссылающихся на $1, с видом связи; scope — видимость для viewer. */
function dependentsSql(scope: string): string {
  const base = (relation: DependentRelation, where: string) => `
    SELECT '${relation}'::text AS relation, r.id, r.title, r.object_type_id
      FROM records r
     WHERE ${where} AND r.account_id = $2 AND r.deleted_at IS NULL ${scope}`;
  return `
    WITH deps AS (
      ${base('counterparty', '(r.counterparty_id = $1 OR r.contact_id = $1) AND r.id <> $1')}
      UNION ALL ${base('parent', 'r.parent_id = $1')}
      UNION ALL ${base('project', 'r.project_id = $1 AND r.id <> $1')}
      UNION ALL ${base('link', `r.id IN (
        SELECT CASE WHEN l.from_id = $1 THEN l.to_id ELSE l.from_id END
          FROM record_links l WHERE l.from_id = $1 OR l.to_id = $1)`)}
    ), ranked AS (
      SELECT d.*, row_number() OVER (PARTITION BY d.relation, d.object_type_id ORDER BY d.id DESC) AS rn
        FROM deps d
    )
    SELECT x.relation, ot.key AS "typeKey", ot.name AS "typeName", count(*)::int AS count,
           COALESCE(jsonb_agg(jsonb_build_object('id', x.id, 'title', x.title) ORDER BY x.id DESC)
                    FILTER (WHERE x.rn <= ${SAMPLES_PER_GROUP}), '[]'::jsonb) AS samples
      FROM ranked x JOIN object_types ot ON ot.id = x.object_type_id AND ot.account_id = $2
     GROUP BY x.relation, ot.key, ot.name
     ORDER BY count(*) DESC, ot.name`;
}

/** Связанные с записью записи, видимые viewer. 404 — запись не видна. */
export async function recordDependents(id: number, viewer: Viewer): Promise<RecordDependents> {
  return withRecordActor(viewer.userId, async () => {
    if (!(await getRecord(id, viewer))) throw fail(404, 'Запись не найдена');
    const acc = await accountId();
    const params: unknown[] = [id, acc];
    const scope = recordReadScopeSql(viewer, params, await readScopeOf(viewer));
    const rows = (await pool.query(dependentsSql(scope), params)).rows as Array<
      Omit<DependentGroup, 'samples'> & { samples: Array<{ id: number | string; title: string }> }
    >;
    const groups = rows
      .map((row) => ({ ...row, samples: row.samples.map((s) => ({ id: Number(s.id), title: s.title })) }))
      .sort((a, b) => RELATION_ORDER.indexOf(a.relation) - RELATION_ORDER.indexOf(b.relation));
    return { total: groups.reduce((sum, g) => sum + g.count, 0), groups };
  });
}
