// Где у задачи место в бэклоге — куски SQL, общие для чтения очереди и её порядка (GitLab #380).
//
// Своего хранилища у бэклога нет. Задача в нём — это открытая принятая задача
// проекта, которую ещё не взяли в работу: её карточка стоит в колонке бэклога
// (или доски у неё нет вовсе), и ни в один идущий спринт она не входит.

/**
 * Колонки досок с признаком «это бэклог». Правило то же, что у закрытия спринта
 * и приёма из «Разбора»: колонка со стадией backlog, а если такой на доске нет —
 * первая (доски, приехавшие импортом, стадий не имеют).
 */
export function boardColumnsCte(boardIdsSql: string): string {
  return `SELECT c.id, c.board_id,
            (c.stage = 'backlog' OR (
              NOT bool_or(c.stage = 'backlog') OVER (PARTITION BY c.board_id)
              AND row_number() OVER (PARTITION BY c.board_id ORDER BY c.position, c.id) = 1
            )) AS is_backlog
       FROM board_columns c
      WHERE c.board_id IN (${boardIdsSql})`;
}

/** Рабочая доска b: не вехи, не закрыта и не в архиве. */
const WORK_BOARD_SQL = `b.kind <> 'milestones' AND b.archived_at IS NULL AND b.closed_at IS NULL`;
const SPRINT_BOARD_SQL = `b.kind = 'sprint'`;
/** Какое из рабочих размещений l задачи главное — первое в этом порядке. onSprint — стоит ли оно на доске-спринте. */
const mainPlaceOrder = (onSprint: string): string => `(${onSprint}) DESC, l.is_primary DESC, l.board_id`;

/**
 * Рабочее место одной задачи: главное размещение, а без него — первая доска.
 * Доски вех не считаются: это план, а не работа. Закрытые и архивные — тоже.
 * Ставится в LATERAL: место ищется по индексу record_locations для каждой строки.
 */
export function mainPlaceSql(recordIdSql: string): string {
  return `SELECT l.board_id, l.column_id, l.sort_rank, b.kind
       FROM record_locations l
       JOIN boards b ON b.id = l.board_id
      WHERE l.account_id = $1
        AND l.record_id = ${recordIdSql}
        AND ${WORK_BOARD_SQL}
      ORDER BY ${mainPlaceOrder(SPRINT_BOARD_SQL)}
      LIMIT 1`;
}

/**
 * Рабочие места всех задач CTE taskCte (столбец id) за один проход — для тысяч задач. Правило то же, что
 * у mainPlaceSql: отдельный поиск с сортировкой на каждую задачу был самой дорогой частью очереди (#402).
 *
 * Доска проверяется принадлежностью к набору, а не соединением: при ошибке в числе задач база заново
 * соединяла размещение с досками на каждую задачу. IS TRUE обязательно — простое IN в WHERE планировщик
 * сам превращает в соединение, а так набор строится один раз (hashed SubPlan).
 */
export function mainPlacesOfAllSql(taskCte: string): string {
  const onBoard = (where: string): string => `(l.board_id IN (SELECT b.id FROM boards b WHERE b.account_id = $1 AND ${where})) IS TRUE`;
  return `SELECT DISTINCT ON (l.record_id) l.record_id, l.board_id, l.column_id, l.sort_rank
       FROM ${taskCte} t
      CROSS JOIN LATERAL (SELECT * FROM record_locations WHERE record_id = t.id AND account_id = $1 OFFSET 0) l
      WHERE ${onBoard(WORK_BOARD_SQL)}
      ORDER BY l.record_id, ${mainPlaceOrder(onBoard(SPRINT_BOARD_SQL))}`;
}

/** Рабочие места нескольких задач — тем же правилом. recordIdsSql отдаёт номера без повторов. */
export function mainPlacesCte(recordIdsSql: string): string {
  return `SELECT ids.record_id, place.board_id, place.column_id, place.sort_rank, place.kind
       FROM (${recordIdsSql}) ids(record_id)
      CROSS JOIN LATERAL (${mainPlaceSql('ids.record_id')}) place`;
}

/** Незакрытый релиз: его доска b открыта и не в архиве. */
export const RELEASE_OPEN_SQL = '(b.closed_at IS NULL AND b.archived_at IS NULL)';

/**
 * Карточка r доски вех b — это веха, а не задача: родителя на этой доске у неё нет
 * и либо есть подзадачи, либо нет другой, рабочей доски. Задачу, которую на доску вех
 * поставила привязка к релизу, выдаёт рабочая доска без подзадач.
 */
export const MILESTONE_CARD_SQL = `(
  NOT EXISTS (SELECT 1 FROM record_locations pl WHERE pl.board_id = b.id AND pl.record_id = r.parent_id)
  AND (EXISTS (SELECT 1 FROM records ch WHERE ch.parent_id = r.id AND ch.deleted_at IS NULL)
       OR NOT EXISTS (SELECT 1 FROM record_locations ol JOIN boards ob ON ob.id = ol.board_id
                       WHERE ol.record_id = r.id AND ob.kind <> 'milestones')))`;

/** Ключи статусов задач, ожидающих проверки QA (GitLab #429). */
export const QA_STATUS_KEYS = ['review', 'testing', 'qa', 'verification'] as const;

/**
 * Задача r (с LEFT JOIN statuses s) ждёт проверки QA:
 * либо её статус — review / testing / qa / verification,
 * либо она стоит на открытой неархивной доске в колонке проверки (stage='review' или status_key из списка).
 */
export const QA_AWAITING_PREDICATE_SQL = `(
  LOWER(COALESCE(s.key, '')) = ANY(ARRAY['review', 'testing', 'qa', 'verification'])
  OR EXISTS (
    SELECT 1
      FROM record_locations qrl
      JOIN board_columns qbc ON qbc.id = qrl.column_id AND qbc.account_id = qrl.account_id
      JOIN boards qb ON qb.id = qrl.board_id AND qb.account_id = qrl.account_id
     WHERE qrl.account_id = r.account_id
       AND qrl.record_id = r.id
       AND qb.archived_at IS NULL
       AND qb.closed_at IS NULL
       AND (
         qbc.stage = 'review'
         OR LOWER(COALESCE(qbc.status_key, '')) = ANY(ARRAY['review', 'testing', 'qa', 'verification'])
       )
  )
)`;
