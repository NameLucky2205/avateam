import { z } from 'zod';
import { pool } from './db.js';
import { accountId } from './metamodel.js';
import { zonedParts } from '@avateam/shared';
import { dayTimeZone } from './overdue.js';
import { recordReadScopeSql, type Viewer } from './records.js';
import { withRecordActor } from './records/scope.js';
import { readScopeOf } from './dev/project-access.js';
import { hiddenFieldForMemberSql } from './permissions.js';
import { resolveTaskViewScope, taskViewScopeSql, type TaskViewOptions } from './task-view-scope.js';

// Сквозной поиск по записям аккаунта с учётом RBAC-видимости.
// owner/admin видят все записи; member — только свои (команды/автор/исполнитель/
// проект с учётом can_view/row_scope — см. recordReadScopeSql в records.ts).
//
// tsvector + GIN (records.search_vector, record_actions.search_vector — миграция
// 0107_fulltext_search) вместо ILIKE '%q%': на 554k record_actions ILIKE давал
// Seq Scan даже с trgm-индексами из 0045 (составной OR по трём источникам не
// сводился планировщиком к одному дешёвому пути). websearch_to_tsquery принимает
// произвольный пользовательский ввод (кавычки, минус, пустая строка) и никогда не
// бросает синтаксическую ошибку — в отличие от to_tsquery с ручными операторами.

const DEFAULT_LIMIT = 30;
const MAX_LIMIT = 100;
const MAX_SEARCH_QUERY_LEN = 200;
const LANG = 'russian';
/** «60740» или «#60740»; длиннее 15 цифр — не номер записи (и не влезет в bigint). */
const RECORD_NUMBER = /^#?(\d{1,15})$/;

// Валидация общая для HTTP и прямых вызовов (MCP/AI). Math.min/Math.max
// сохраняют NaN, поэтому раньше неверный page/limit доходил до PostgreSQL
// и превращался в 500. Ограничение page также защищает точность OFFSET.
const positiveInteger = z.preprocess(
  value => typeof value === 'string' ? Number(value) : value,
  z.number().finite().int().positive().safe()
);
export const searchPaginationSchema = z.object({
  page: positiveInteger.refine(value => value <= Math.floor(Number.MAX_SAFE_INTEGER / MAX_LIMIT), {
    message: 'Слишком большой номер страницы',
  }).default(1),
  limit: positiveInteger.transform(value => Math.min(value, MAX_LIMIT)).default(DEFAULT_LIMIT),
});

export interface SearchHit {
  id: number;
  title: string;
  objectTypeKey: string;
  objectTypeName: string;
  statusName: string | null;
  statusColor: string | null;
  matchedIn: 'title' | 'fields' | 'feed'; // где нашлось — для контекста в UI
  rank: number; // ts_rank — для сортировки/отладки на клиенте не обязателен
  /**
   * Чем запись отличается от соседей с тем же названием: у договора — номер,
   * дата и вид. Договоры названы по организации, и поиск «УФНС» давал
   * несколько одинаковых строк (жучок №99). null — подписи нет.
   */
  detail: string | null;
  /**
   * Запись поставлена «На удаление» (тестовая или ошибочная, жучок №211, п. 5):
   * в поиске она остаётся — её надо найти, чтобы удалить, — но с пометкой и
   * после остальных.
   */
  deleteRequested: boolean;
}

/** Знак номера, который уже стоит в самом номере: «№40-2023», «N 5», «#7». */
const NUMBER_SIGN = /^(?:№|N[oº°]?\.?(?=\s|\d)|#)\s*/i;

/**
 * Дата договора для подписи: дата сформированной редакции с этим номером
 * (GitLab #126), без неё — поле «Начало», а без него — «Старт» записи в поясе
 * организации (жучок №224).
 */
function contractDate(docDate: unknown, start: unknown, startAt: unknown, tz: string): string | null {
  for (const v of [docDate, start]) {
    const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(typeof v === 'string' ? v.trim() : '');
    if (iso) return `${iso[3]}.${iso[2]}.${iso[1]}`;
  }
  if (startAt == null || startAt === '') return null;
  const at = startAt instanceof Date ? startAt : new Date(String(startAt));
  if (Number.isNaN(at.getTime())) return null;
  const p = zonedParts(at, tz);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${pad(p.day)}.${pad(p.month)}.${p.year}`;
}

/**
 * Подпись договора: «№ 33 от 23.08.2022 · КриптоПро».
 *
 * «от» — дата договора: дата сформированной редакции с этим номером. Было
 * (GitLab #126): «№ 120/26 от 20.10.2026» — дата «Начала», а договор от
 * 19.10.2026. Своего поля «Дата договора» у карточки нет, поэтому без
 * сформированной редакции (договоры из Planfix) остаётся «Начало», а без него —
 * «Старт» записи: «Начала» нет у 156 договоров из 834 (боевой, 20.10.2026), у
 * 155 из них есть «Старт» (жучок №224).
 *
 * Номер, перенесённый из Planfix, бывает уже со знаком («№40-2023 ИКТ»), и
 * подпись выходила «№ №40-2023 ИКТ».
 */
export function contractDetail(
  number: unknown, docDate: unknown, start: unknown, kind: unknown, startAt: unknown = null, tz = 'UTC',
): string | null {
  const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
  const no = text(number).replace(NUMBER_SIGN, '').trim();
  const date = contractDate(docDate, start, startAt, tz);
  const parts = [
    no ? `№ ${no}` : '',
    date ? `от ${date}` : '',
  ].filter(Boolean).join(' ');
  return [parts, text(kind)].filter(Boolean).join(' · ') || null;
}

export interface SearchResult {
  data: SearchHit[];
  meta: { total: number; page: number; limit: number };
}

/**
 * Сквозной поиск: по заголовку записи, по значениям её полей (data JSONB) и по
 * тексту ленты/комментариев (record_actions.text) — тремя independent-индексными
 * путями, объединёнными OR/IN (семи-джойн, как и раньше). Пустой запрос -> пустая
 * страница. Ввод — ТОЛЬКО через $-параметр, включая сам поисковый термин
 * (websearch_to_tsquery валидирует/парсит его сама, инъекции через $2 нет).
 */
export async function searchRecords(q: string, viewer: Viewer, opts?: TaskViewOptions & { page?: number; limit?: number }): Promise<SearchResult> {
  const term = q.trim().slice(0, MAX_SEARCH_QUERY_LEN);
  const { page, limit } = searchPaginationSchema.parse(opts ?? {});
  if (term.length === 0) return { data: [], meta: { total: 0, page, limit } };

  return withRecordActor(viewer.userId, () => searchRecordsInPermissionContext(term, page, limit, viewer, opts));
}

async function searchRecordsInPermissionContext(
  term: string,
  page: number,
  limit: number,
  viewer: Viewer,
  opts?: TaskViewOptions & { page?: number; limit?: number },
): Promise<SearchResult> {
  const acc = await accountId();
  const hiddenSql = viewer.isStaff ? '' : 'AND a.is_hidden = false';
  const params: unknown[] = [acc, term];
  // Видимость — списками один раз на запрос (readScopeOf): обход проектов
  // в COUNT и в выборке включал JIT в обоих (аудит 22.10.2026).
  const scope = `${recordReadScopeSql(viewer, params, await readScopeOf(viewer))}
    ${taskViewScopeSql(await resolveTaskViewScope(viewer, opts), params)}`;

  /*
   * Номер записи («60740», «#60740») — это тоже запрос.
   *
   * Номер виден в списке и в ссылке, а поиск искал только текст: по номеру
   * задачи находилось «ничего» (жучок №186). Ищем и номер записи, и номер на
   * доске (seq); такая запись встаёт первой.
   */
  const num = RECORD_NUMBER.exec(term);
  const numIdx = num ? params.push(Number(num[1])) : 0;
  const numberMatch = numIdx ? `(r.id = $${numIdx} OR r.seq = $${numIdx})` : 'false';
  // В ORDER BY константа недопустима («non-integer constant in ORDER BY»):
  // без номера в запросе этого ключа сортировки нет вовсе.
  // При пустом seq выражение «id совпал OR seq совпал» может дать NULL.
  // DESC поставит NULL перед true. Различаем оба номера и текст явно.
  const numberOrder = numIdx
    ? `CASE WHEN r.id = $${numIdx} THEN 0 WHEN r.seq = $${numIdx} THEN 1 ELSE 2 END,\n               `
    : '';

  /*
   * Совпадение в полях — только в тех, что смотрящему видны, и без устаревшего
   * _weeekDescription, если у записи уже есть актуальная страница в record_pages (#588).
   *
   * search_vector собран из title и значений data (0204), и участник находил
   * сделку по значению закрытого ему «Интереса» (жучки №235–237), а записи из
   * Weeek находились по удалённому тексту из _weeekDescription даже после правки
   * страницы (#588). Индексный предикат оставляем первым — он отбирает кандидатов
   * по GIN; у типов со скрытыми полями или с устаревшим _weeekDescription
   * совпадение перепроверяем по очищенному data.
   */
  const staleWeeekDescSql = `(r.data ? '_weeekDescription'
        AND EXISTS (SELECT 1 FROM record_pages rp
                     WHERE rp.account_id = r.account_id AND rp.record_id = r.id))`;
  const fieldsMatch = viewer.role === 'member'
    ? `(r.search_vector @@ websearch_to_tsquery('${LANG}', $2)
        AND ((NOT EXISTS (SELECT 1 FROM field_permissions fp
                           WHERE fp.object_type_id = r.object_type_id AND fp.role = 'member' AND NOT fp.can_view)
              AND NOT ${staleWeeekDescSql})
             OR (to_tsvector('${LANG}', coalesce(r.title, '')) || jsonb_to_tsvector('${LANG}',
                  public.record_search_values(
                    (CASE WHEN ${staleWeeekDescSql}
                          THEN coalesce(r.data, '{}'::jsonb) - '_weeekDescription'
                          ELSE coalesce(r.data, '{}'::jsonb) END)
                    - ARRAY(
                      SELECT fp.field_key FROM field_permissions fp
                       WHERE fp.object_type_id = r.object_type_id AND fp.role = 'member' AND NOT fp.can_view
                    )
                  ), '["string", "numeric"]')) @@ websearch_to_tsquery('${LANG}', $2)))`
    : `(r.search_vector @@ websearch_to_tsquery('${LANG}', $2)
        AND (NOT ${staleWeeekDescSql}
             OR (to_tsvector('${LANG}', coalesce(r.title, '')) || jsonb_to_tsvector('${LANG}',
                  public.record_search_values(coalesce(r.data, '{}'::jsonb) - '_weeekDescription'),
                  '["string", "numeric"]')) @@ websearch_to_tsquery('${LANG}', $2)))`;
  // Актуальное описание записи хранится в record_pages.plain (#588).
  const pageSemiJoinSql = `r.id IN (
        SELECT rp.record_id FROM record_pages rp
         WHERE rp.account_id = $1
           AND to_tsvector('${LANG}', coalesce(rp.plain, '')) @@ websearch_to_tsquery('${LANG}', $2)
      )`;
  const pageExistsSql = `EXISTS (
        SELECT 1 FROM record_pages rp
         WHERE rp.account_id = r.account_id
           AND rp.record_id = r.id
           AND to_tsvector('${LANG}', coalesce(rp.plain, '')) @@ websearch_to_tsquery('${LANG}', $2)
      )`;
  // Подпись договора — из его полей: скрытое поле в неё не попадает.
  const dataText = (key: string): string => viewer.role === 'member'
    ? `CASE WHEN ${hiddenFieldForMemberSql('r.object_type_id', `'${key}'`)} THEN NULL ELSE r.data->>'${key}' END`
    : `r.data->>'${key}'`;

  // Семи-джойн на record_pages и record_actions: запись матчится, если её
  // номер, видимые поля, актуальное описание (record_pages.plain) или лента
  // попадают под запрос. Тот же предикат используется в COUNT и в основной
  // выборке — иначе total разъедется со списком.
  const matchSql = `
    (
      ${numberMatch}
      OR ${fieldsMatch}
      OR ${pageSemiJoinSql}
      OR r.id IN (
        SELECT a.record_id FROM record_actions a
         WHERE a.search_vector @@ websearch_to_tsquery('${LANG}', $2)
           AND a.is_deleted = false
           ${hiddenSql}
      )
    )`;

  const whereSql = `
    r.account_id = $1
    AND r.deleted_at IS NULL
    AND ${matchSql}
    ${scope}`;

  const total = Number((await pool.query(
    `SELECT count(*)::int AS n FROM records r WHERE ${whereSql}`,
    params
  )).rows[0].n);

  params.push(limit); const limIdx = params.length;
  params.push((page - 1) * limit); const offIdx = params.length;

  const rows = (await pool.query(
    `SELECT r.id, r.title, ot.key AS "objectTypeKey", ot.name AS "objectTypeName",
            s.name AS "statusName", s.color AS "statusColor",
            ${dataText('number')} AS "number", ${dataText('start')} AS "start", ${dataText('kind')} AS "kind",
            r.start_at AS "startAt",
            (SELECT to_char(d.doc_date, 'YYYY-MM-DD') FROM documents d
              WHERE d.record_id = r.id AND d.doc_date IS NOT NULL
                AND d.number = NULLIF(btrim(${dataText('number')}), '')
              ORDER BY d.id DESC LIMIT 1) AS "docDate",
            (r.delete_requested_at IS NOT NULL) AS "deleteRequested",
            CASE
              WHEN ${numberMatch} THEN 'title'
              WHEN to_tsvector('${LANG}', coalesce(r.title,'')) @@ websearch_to_tsquery('${LANG}', $2) THEN 'title'
              WHEN ${fieldsMatch} OR ${pageExistsSql} THEN 'fields'
              ELSE 'feed'
            END AS "matchedIn",
            GREATEST(
              CASE WHEN ${fieldsMatch} THEN ts_rank(r.search_vector, websearch_to_tsquery('${LANG}', $2)) ELSE 0 END,
              COALESCE((
                SELECT ts_rank(setweight(to_tsvector('${LANG}', coalesce(rp.plain, '')), 'B'), websearch_to_tsquery('${LANG}', $2))
                  FROM record_pages rp
                 WHERE rp.account_id = r.account_id
                   AND rp.record_id = r.id
                   AND to_tsvector('${LANG}', coalesce(rp.plain, '')) @@ websearch_to_tsquery('${LANG}', $2)
              ), 0),
              COALESCE((
                SELECT max(ts_rank(a.search_vector, websearch_to_tsquery('${LANG}', $2)))
                  FROM record_actions a
                 WHERE a.record_id = r.id
                   AND a.is_deleted = false
                   AND a.search_vector @@ websearch_to_tsquery('${LANG}', $2)
                   ${hiddenSql}
              ), 0)
            ) AS rank
       FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id
       LEFT JOIN statuses s ON s.id = r.status_id
      WHERE ${whereSql}
      -- Сначала то, что названо запросом: точное название, затем совпадение в
      -- названии, и только потом вес. По одному весу запись с длинной лентой
      -- обгоняла саму искомую: «Фтизиатр» выдавал обращения контрагента, а
      -- его дубль #5718 уезжал за первую страницу; так же «терялись» проекты
      -- при поиске по их же названию (жучки №151, №133).
      ORDER BY ${numberOrder}lower(btrim(coalesce(r.title, ''))) = lower($2) DESC,
               to_tsvector('${LANG}', coalesce(r.title,'')) @@ websearch_to_tsquery('${LANG}', $2) DESC,
               (r.delete_requested_at IS NOT NULL) ASC,
               rank DESC, r.id DESC
      LIMIT $${limIdx} OFFSET $${offIdx}`,
    params
  )).rows;
  // Даты договоров — в поясе организации; спрашиваем его, только если договоры есть.
  const tz = rows.some((r) => r.objectTypeKey === 'contract') ? await dayTimeZone() : 'UTC';

  return {
    data: rows.map((r): SearchHit => ({
      id: r.id,
      title: r.title,
      objectTypeKey: r.objectTypeKey,
      objectTypeName: r.objectTypeName,
      statusName: r.statusName ?? null,
      statusColor: r.statusColor ?? null,
      matchedIn: r.matchedIn,
      rank: Number(r.rank),
      detail: r.objectTypeKey === 'contract' ? contractDetail(r.number, r.docDate, r.start, r.kind, r.startAt, tz) : null,
      deleteRequested: r.deleteRequested === true,
    })),
    meta: { total, page, limit },
  };
}
