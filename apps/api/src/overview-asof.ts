/**
 * Состояние записи «на момент» по ленте: исполнитель, срок и сумма.
 *
 * «Было» в плитках Обзора считалось по ТЕКУЩИМ исполнителям, срокам и суммам
 * (GitLab #47): задачу переназначили сегодня — и она исчезала из «моих» и на
 * прошлой неделе, срок сдвинули — пропадала из прошлой просрочки, сумму
 * сделки исправили — менялся пайплайн месяц назад. Отсюда одинаковая динамика
 * при разных периодах. Истории значений в таблицах нет, поэтому восстанавливаем
 * их по ленте, как статус в openAtSql (overview.ts): значение на момент T — то,
 * из которого запись ушла первой правкой после T, а без правок после T —
 * нынешнее.
 *
 * Все фрагменты — для records с алиасом `r`; значения приходят $-параметрами.
 */
import { numericTextSql } from './amount-sql.js';

/**
 * Записи о назначении, которые не меняли состав, а дописывали прошлое задним
 * числом: бэкфилл исполнителей (0188), исполнители из Planfix (0190,
 * planfix-assignees.ts). Их время — момент миграции, а не назначения.
 */
// COALESCE обязателен: у обычной записи source нет, `NULL = 'planfix'` даёт
// NULL, и `NOT (…)` отбрасывал ВСЕ настоящие назначения — переданная задача
// в прошлом исчезала у прежнего исполнителя (CI 19.10.2026).
const RESTORED_ASSIGNMENT = `(aa.payload ? 'backfill' OR aa.payload ? 'migration'
    OR COALESCE(aa.payload->>'source', '') = 'planfix')`;

/**
 * Пользователь $user имел роль на записи в момент $at.
 * role = 'assignee' — исполнитель, 'auditor' — наблюдатель (срез задач),
 * null — любая роль на записи (срез «мои» у сделок: автор или участник).
 */
export function assigneeAtSql(userParam: string, atParam: string, role: 'assignee' | 'auditor' | null): string {
  const roleAction = role ? ` AND aa.payload->>'role' = '${role}'` : '';
  const roleNow = role ? ` AND ra.role = '${role}'` : '';
  // Старые массовые исправления центра качества данных (#612) писали только
  // { kind: 'data_quality', check: 'missing_assignee', fix: { assigneeId } }
  // без стандартного события kind='assignee': до этой правки исполнителя не было.
  const legacyDataQuality = role === 'auditor'
    ? ''
    : ` OR aa.payload @> jsonb_build_object('kind', 'data_quality', 'check', 'missing_assignee', 'fix', jsonb_build_object('assigneeId', ${userParam}::bigint))`;
  /*
   * Кандидаты — те, у кого человек имеет роль сейчас или менялся после
   * момента. Без этой отсечки подзапрос по ленте шёл по каждой задаче
   * аккаунта: на боевых 30 тыс. задач — 170 мс против 14 мс с ней.
   */
  const candidates = `r.id IN (
      SELECT ra.record_id FROM record_assignees ra WHERE ra.user_id = ${userParam}::bigint${roleNow}
      UNION ALL
      SELECT aa.record_id FROM record_actions aa
       WHERE aa.type = 'system' AND aa.created_at >= ${atParam}
         AND aa.payload @> jsonb_build_object('kind', 'assignee', 'userId', ${userParam}::bigint))`;
  return `${candidates} AND COALESCE(
      (SELECT CASE
                WHEN aa.payload->>'kind' = 'data_quality' THEN FALSE
                ELSE aa.payload->>'action' = 'removed'
              END
         FROM record_actions aa
        WHERE aa.record_id = r.id AND aa.type = 'system'
          AND aa.created_at >= ${atParam}
          AND (
            (aa.payload->>'kind' = 'assignee'
             AND aa.payload @> jsonb_build_object('userId', ${userParam}::bigint)${roleAction}
             AND aa.payload->>'action' IN ('added', 'removed')
             AND NOT ${RESTORED_ASSIGNMENT})${legacyDataQuality}
          )
        ORDER BY aa.created_at, aa.id
        LIMIT 1),
      EXISTS (SELECT 1 FROM record_assignees ra
               WHERE ra.record_id = r.id AND ra.user_id = ${userParam}::bigint${roleNow}))`;
}

/**
 * Пользователь $user был постановщиком записи (author_id) в момент $at (#614).
 * Если после $at постановщика меняли (field_change по key='authorId'), берём
 * прежнее значение `old` из первой правки; иначе — текущий r.author_id.
 */
export function authorAtSql(userParam: string, atParam: string): string {
  const candidates = `(r.author_id = ${userParam}::bigint OR r.id IN (
      SELECT fa.record_id FROM record_actions fa
       WHERE fa.type = 'field_change' AND fa.created_at >= ${atParam}
         AND fa.payload->'changes' @> jsonb_build_array(jsonb_build_object('key', 'authorId'))))`;
  return `${candidates} AND COALESCE(
      (SELECT CASE
                WHEN ch ? 'old' AND (ch->>'old') ~ '^[0-9]+$'
                  THEN (ch->>'old')::bigint = ${userParam}::bigint
                ELSE FALSE
              END
         FROM record_actions fa
         CROSS JOIN LATERAL jsonb_array_elements(
           CASE WHEN jsonb_typeof(fa.payload->'changes') = 'array' THEN fa.payload->'changes' ELSE '[]'::jsonb END) ch
        WHERE fa.record_id = r.id AND fa.type = 'field_change'
          AND fa.created_at >= ${atParam}
          AND ch->>'key' = 'authorId'
        ORDER BY fa.created_at, fa.id
        LIMIT 1),
      r.author_id = ${userParam}::bigint)`;
}

/**
 * Прежнее значение поля из первой правки после $at (лента field_change):
 * jsonb-значение `old` или SQL NULL, если правок после $at не было.
 * Для срока учитываем также старые записи data_quality/missing_due (#612):
 * до массовой простановки срок отсутствовал (old = null).
 */
function oldValueAfterSql(fieldKey: 'dueAt' | 'amount', atParam: string): string {
  if (fieldKey === 'dueAt') {
    return `(SELECT v FROM (
         SELECT fa.created_at, fa.id,
                CASE WHEN ch ? 'old' THEN ch->'old' ELSE 'null'::jsonb END AS v
           FROM record_actions fa
           CROSS JOIN LATERAL jsonb_array_elements(
             CASE WHEN jsonb_typeof(fa.payload->'changes') = 'array' THEN fa.payload->'changes' ELSE '[]'::jsonb END) ch
          WHERE fa.record_id = r.id AND fa.type = 'field_change'
            AND fa.created_at >= ${atParam}
            AND ch->>'key' = 'dueAt'
         UNION ALL
         SELECT fa.created_at, fa.id, 'null'::jsonb AS v
           FROM record_actions fa
          WHERE fa.record_id = r.id AND fa.type = 'system'
            AND fa.created_at >= ${atParam}
            AND fa.payload @> '{"kind":"data_quality","check":"missing_due"}'::jsonb
       ) changes
       ORDER BY created_at, id
       LIMIT 1)`;
  }
  return `(SELECT CASE WHEN ch ? 'old' THEN ch->'old' ELSE 'null'::jsonb END
       FROM record_actions fa
       CROSS JOIN LATERAL jsonb_array_elements(
         CASE WHEN jsonb_typeof(fa.payload->'changes') = 'array' THEN fa.payload->'changes' ELSE '[]'::jsonb END) ch
      WHERE fa.record_id = r.id AND fa.type = 'field_change'
        AND fa.created_at >= ${atParam}
        AND ch->>'key' = '${fieldKey}'
      ORDER BY fa.created_at, fa.id
      LIMIT 1)`;
}

/**
 * LATERAL-подзапрос со сроком записи на момент $at: колонка `<alias>.due_at`.
 * Битая строка в ленте не роняет Обзор: такую правку считаем «срока не было».
 */
export function dueAtLateralSql(atParam: string, alias = 'due_t'): string {
  return `LEFT JOIN LATERAL (
      SELECT CASE
               WHEN o.v IS NULL THEN r.due_at
               WHEN jsonb_typeof(o.v) = 'string' AND (o.v #>> '{}') ~ '^\\d{4}-\\d{2}-\\d{2}'
                 THEN (o.v #>> '{}')::timestamptz
               ELSE NULL
             END AS due_at
        FROM (SELECT ${oldValueAfterSql('dueAt', atParam)} AS v) o
    ) ${alias} ON true`;
}

/**
 * LATERAL-подзапрос с суммой сделки на момент $at как текстом: колонка
 * `<alias>.amount_text`. Число из текста — numericTextSql, как у amountSql.
 */
export function amountAtLateralSql(atParam: string, alias = 'amt_t'): string {
  return `LEFT JOIN LATERAL (
      SELECT CASE WHEN o.v IS NULL THEN r.data->>'amount' ELSE o.v #>> '{}' END AS amount_text
        FROM (SELECT ${oldValueAfterSql('amount', atParam)} AS v) o
    ) ${alias} ON true`;
}

/** Сумма сделки на момент — из колонки amountAtLateralSql. */
export function amountAtSql(alias = 'amt_t'): string {
  return numericTextSql(`${alias}.amount_text`);
}
