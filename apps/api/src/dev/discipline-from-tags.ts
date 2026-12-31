// Перенос направления работы из тегов в поле задачи (GitLab #359).
//
// Направление годами вели тегами (Frontend, Backend, Management, UX/UI…). Перенос
// заполняет поле только там, где оно пусто и теги называют ровно одно
// направление. Если тегов-направлений несколько, задача по умолчанию остаётся
// человеку; по выбору владельца её решает правило (`AmbiguousMode`). Теги не трогаются. Каждая заполненная задача помечается
// `_disciplineSource = 'tags'`, поэтому откат снимает только то, что поставил
// перенос, и не задевает направление, выбранное человеком.
//
// Сначала — предпросмотр (dryRun): он ничего не пишет.
import { normalizeTaskDiscipline, TASK_DISCIPLINES, type TaskDiscipline } from '@avateam/shared';
import { tx } from '../db.js';
import { accountId } from '../metamodel.js';

export interface DisciplineTransferInput {
  /** Ничего не писать, только посчитать. По умолчанию — да. */
  dryRun?: boolean;
  /** Снять направление, поставленное переносом. */
  undo?: boolean;
  /** Что делать, когда теги называют несколько направлений. По умолчанию — оставить человеку. */
  ambiguous?: AmbiguousMode;
}

/**
 * Правило для задач, чьи теги называют несколько направлений:
 * - skip — оставить без направления, решает человек;
 * - first — взять направление первого по порядку тега задачи;
 * - priority — взять по порядку `DISCIPLINE_PRIORITY`.
 */
export const AMBIGUOUS_MODES = ['skip', 'first', 'priority'] as const;
export type AmbiguousMode = (typeof AMBIGUOUS_MODES)[number];

/**
 * Порядок для правила «по приоритету». Ремесло важнее управления: задача с
 * тегами «Management» и «Backend» — это работа бэкенда, которую ведёт менеджер.
 * Среди ремёсел порядок — договорённость, а не истина: его видно в окне переноса.
 */
export const DISCIPLINE_PRIORITY: readonly TaskDiscipline[] = [
  'mobile', 'frontend', 'backend', 'devops', 'qa', 'design', 'motion', 'content', 'docs', 'management',
];

/** Направления, названные тегами, без повторов, в порядке тегов. */
export function disciplinesInTags(tags: unknown): TaskDiscipline[] {
  if (!Array.isArray(tags)) return [];
  const found: TaskDiscipline[] = [];
  for (const tag of tags) {
    const norm = normalizeTaskDiscipline(tag);
    if (norm && !found.includes(norm)) found.push(norm);
  }
  return found;
}

/** Выбор из нескольких направлений по правилу; skip — null. */
export function resolveAmbiguous(found: readonly TaskDiscipline[], mode: AmbiguousMode): TaskDiscipline | null {
  if (found.length < 2 || mode === 'skip') return null;
  if (mode === 'first') return found[0]!;
  return DISCIPLINE_PRIORITY.find((d) => found.includes(d)) ?? null;
}

export interface DisciplineTransferReport {
  dryRun: boolean;
  undo: boolean;
  /** Задач на досках разработки без направления (для отката — с направлением от переноса). */
  candidates: number;
  /** Сколько задач получит (получило) какое направление. */
  byDiscipline: Record<TaskDiscipline, number>;
  /** Теги называют несколько направлений — остаются человеку (после применения правила). */
  ambiguous: number;
  /** Правило для спорных, с которым посчитан отчёт. */
  ambiguousMode: AmbiguousMode;
  /** Сколько спорных задач получило направление по правилу; входит в byDiscipline. */
  resolved: number;
  /** Какие сочетания направлений встречаются у спорных задач — все спорные, до правила; не больше 15. */
  ambiguousCombos: Array<{ disciplines: TaskDiscipline[]; count: number; resolvesTo: TaskDiscipline | null }>;
  /** В тегах направления нет. */
  untagged: number;
  /** Сколько записей изменено; при предпросмотре — 0. */
  changed: number;
  /** Примеры для проверки глазами, не больше 20. */
  sample: Array<{ recordId: number; title: string; tags: string[]; discipline: TaskDiscipline }>;
}

export interface TagRow { id: number; title: string; tags: unknown }

function emptyCounts(): Record<TaskDiscipline, number> {
  return Object.fromEntries(TASK_DISCIPLINES.map((d) => [d, 0])) as Record<TaskDiscipline, number>;
}

/** Чистый расчёт переноса: что получит каждая задача. */
export function planDisciplineTransfer(rows: readonly TagRow[], mode: AmbiguousMode = 'skip'): {
  assign: Array<{ id: number; discipline: TaskDiscipline }>;
  report: Omit<DisciplineTransferReport, 'dryRun' | 'undo' | 'changed'>;
} {
  const assign: Array<{ id: number; discipline: TaskDiscipline }> = [];
  const byDiscipline = emptyCounts();
  const sample: DisciplineTransferReport['sample'] = [];
  const combos = new Map<string, { disciplines: TaskDiscipline[]; count: number }>();
  let ambiguous = 0;
  let resolved = 0;
  let untagged = 0;
  for (const row of rows) {
    const found = disciplinesInTags(row.tags);
    if (found.length === 0) { untagged++; continue; }
    let discipline: TaskDiscipline | null = found.length === 1 ? found[0]! : null;
    if (found.length > 1) {
      // Сочетание считаем без порядка: «Frontend + Backend» и «Backend + Frontend» — одно.
      const sorted = TASK_DISCIPLINES.filter((d) => found.includes(d));
      const key = sorted.join('+');
      const combo = combos.get(key) ?? { disciplines: sorted, count: 0 };
      combo.count++;
      combos.set(key, combo);
      discipline = resolveAmbiguous(found, mode);
      if (discipline) resolved++; else ambiguous++;
    }
    if (!discipline) continue;
    assign.push({ id: row.id, discipline });
    byDiscipline[discipline]++;
    if (sample.length < 20) {
      sample.push({
        recordId: row.id, title: row.title, discipline,
        tags: (row.tags as unknown[]).filter((t): t is string => typeof t === 'string').slice(0, 10),
      });
    }
  }
  const ambiguousCombos = [...combos.values()]
    .sort((x, y) => y.count - x.count || x.disciplines.join().localeCompare(y.disciplines.join()))
    .slice(0, 15)
    // Для «по первому тегу» исход зависит от порядка тегов задачи, а не от сочетания.
    .map((c) => ({ ...c, resolvesTo: mode === 'priority' ? resolveAmbiguous(c.disciplines, mode) : null }));
  return {
    assign,
    report: { candidates: rows.length, byDiscipline, ambiguous, ambiguousMode: mode, resolved, ambiguousCombos, untagged, sample },
  };
}

// Только задачи раздела «Разработка»: те, что лежат на досках. Общий раздел
// «Задачи» с бизнес-задачами перенос не затрагивает.
const ON_DEV_BOARD = `EXISTS (SELECT 1 FROM record_locations l WHERE l.record_id = r.id AND l.account_id = r.account_id)`;
const TASK = `r.account_id = $1 AND r.deleted_at IS NULL
  AND r.object_type_id IN (SELECT id FROM object_types WHERE account_id = $1 AND key = 'task')`;
// Защита от стирания ручных правок, сделанных уже после переноса (#781):
// перенос пишет напрямую в records без field_change, а ручная правка всегда
// оставляет запись field_change по ключу 'discipline'. Если последнее изменение
// поля discipline задало непустое значение (а не очистило его до переноса),
// значит направление выбрал человек и отмена переноса не должна его трогать.
const MANUAL_DISCIPLINE_CHANGE = `EXISTS (
  SELECT 1
    FROM (
      SELECT ch->>'new' AS new_val
        FROM record_actions ra
        CROSS JOIN LATERAL jsonb_array_elements(
          CASE WHEN jsonb_typeof(ra.payload->'changes') = 'array'
               THEN ra.payload->'changes'
               ELSE '[]'::jsonb
          END
        ) AS ch
       WHERE ra.record_id = r.id
         AND ra.type = 'field_change'
         AND ch->>'key' = 'discipline'
       ORDER BY ra.id DESC
       LIMIT 1
    ) latest_disc
   WHERE NULLIF(btrim(COALESCE(latest_disc.new_val, '')), '') IS NOT NULL
)`;
const UNDO_ELIGIBLE = `${TASK}
  AND r.data->>'_disciplineSource' = 'tags'
  AND NULLIF(btrim(COALESCE(r.data->>'discipline', '')), '') IS NOT NULL
  AND (
    NULLIF(btrim(COALESCE(r.data->>'_disciplineFromTags', '')), '') IS NULL
    OR lower(btrim(r.data->>'discipline')) = lower(btrim(r.data->>'_disciplineFromTags'))
  )
  AND NOT ${MANUAL_DISCIPLINE_CHANGE}`;

export async function transferDisciplineFromTags(input: DisciplineTransferInput = {}): Promise<DisciplineTransferReport> {
  const dryRun = input.dryRun !== false;
  const undo = input.undo === true;
  const acc = await accountId();
  return tx(async (client) => {
    if (undo) {
      const rows = (await client.query<{ id: string | number; discipline: string | null }>(
        `SELECT r.id, r.data->>'discipline' AS discipline FROM records r
          WHERE ${UNDO_ELIGIBLE}${dryRun ? '' : ' FOR UPDATE OF r'}`, [acc])).rows;
      const byDiscipline = emptyCounts();
      for (const row of rows) {
        const d = normalizeTaskDiscipline(row.discipline);
        if (d) byDiscipline[d]++;
      }
      let changed = 0;
      if (!dryRun && rows.length) {
        const ids = rows.map((row) => Number(row.id));
        changed = (await client.query(
          `UPDATE records r SET data = r.data - 'discipline' - '_disciplineSource' - '_disciplineFromTags'
            WHERE r.account_id = $1 AND r.id = ANY($2::bigint[])`, [acc, ids])).rowCount ?? 0;
      }
      return {
        dryRun, undo, candidates: rows.length, byDiscipline, ambiguous: 0, ambiguousMode: 'skip', resolved: 0,
        ambiguousCombos: [], untagged: 0, changed, sample: [],
      };
    }

    const rows = (await client.query<{ id: string | number; title: string | null; tags: unknown }>(
      `SELECT r.id, r.title, r.data->'tags' AS tags FROM records r
        WHERE ${TASK} AND ${ON_DEV_BOARD}
          AND NULLIF(btrim(COALESCE(r.data->>'discipline', '')), '') IS NULL
        ORDER BY r.id${dryRun ? '' : ' FOR UPDATE OF r'}`, [acc])).rows
      .map((r) => ({ id: Number(r.id), title: String(r.title ?? ''), tags: r.tags }));
    const { assign, report } = planDisciplineTransfer(rows, input.ambiguous ?? 'skip');
    let changed = 0;
    if (!dryRun && assign.length) {
      changed = (await client.query(
        `UPDATE records r
            SET data = r.data || jsonb_build_object(
              'discipline', x.discipline,
              '_disciplineSource', 'tags',
              '_disciplineFromTags', x.discipline
            )
           FROM unnest($2::bigint[], $3::text[]) AS x(id, discipline)
          WHERE r.id = x.id AND r.account_id = $1
            AND NULLIF(btrim(COALESCE(r.data->>'discipline', '')), '') IS NULL`,
        [acc, assign.map((a) => a.id), assign.map((a) => a.discipline)])).rowCount ?? 0;
    }
    return { dryRun, undo, ...report, changed };
  });
}
