import { DEAL_OPEN_SQL } from './deal-stage.js';

// «Запись открыта» — одно определение на весь сервер.
//
// Список считал «Активные» в браузере (records/list-model.ts:isListedActive) по
// первым 2000 загруженным строкам: «570 из 2000 / 29 990» — активных среди
// загруженного куска, а не в базе, и через минуту при той же выборке «399 из
// 1800» (жучки №133, №137). Чтобы сервер считал то же самое, правило браузера
// повторено здесь словами SQL, и все выборки берут его отсюда.
//
// Правило (как в list-model.ts):
//   • системный статус должен быть активным, у сделки также не должно быть исхода;
//   • статуса нет, но запись пришла из Planfix со своим статусом — решает
//     data._planfixStatus.isActive (статус без названия не считается);
//   • не знаем ничего — запись открыта: прятать её из-за незнания нельзя;
//   • у договора «действует» — отдельный этап: статус active или статус
//     Planfix №199 у записи без системного статуса.
//
// Ожидает в запросе алиасы r (records), s (LEFT JOIN statuses), а для
// LISTED_OPEN_SQL ещё ot (object_types) — так устроены все выборки списков.

export const PLANFIX_STATUS_NAMED = `COALESCE(r.data->'_planfixStatus'->>'name', '') <> ''`;

/** Запись не отмечена как дубль другой (GitLab #316): дубли не раздувают счётчики открытых. */
export const NOT_DUPLICATE_SQL = `NOT EXISTS (SELECT 1 FROM record_links dl WHERE dl.from_id = r.id AND dl.kind = 'duplicate')`;

/** Открыта ли запись по статусу (без особого правила договоров). Никогда не NULL. */
export const RECORD_OPEN_SQL = `(${NOT_DUPLICATE_SQL} AND COALESCE(s.active, CASE
    WHEN ${PLANFIX_STATUS_NAMED}
      THEN r.data->'_planfixStatus'->'isActive' IS DISTINCT FROM 'false'::jsonb
    ELSE true
  END))`;

/** «Действующий» договор: этап active или статус Planfix №199 без системного статуса. */
const CONTRACT_ACTIVE_SQL = `(s.key IS NOT DISTINCT FROM 'active'
    OR (s.id IS NULL AND ${PLANFIX_STATUS_NAMED}
        AND COALESCE(r.data->'_planfixStatus'->>'id', '') = '199'))`;

/**
 * Запись показывается в пресете «Активные» («Действуют» у договоров).
 * COALESCE снаружи — чтобы NOT от этого выражения не терял записи с NULL.
 */
export const LISTED_OPEN_SQL = `COALESCE(CASE WHEN ot.key = 'contract'
    THEN ${CONTRACT_ACTIVE_SQL}
    WHEN ot.key = 'deal' AND s.id IS NOT NULL THEN (${NOT_DUPLICATE_SQL} AND ${DEAL_OPEN_SQL})
    ELSE ${RECORD_OPEN_SQL}
  END, true)`;
