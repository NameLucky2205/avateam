import { pool } from '../db.js';
import { recordReadScopeSql, type Viewer } from '../records.js';

/**
 * Договоры ERP, связанные со сделками dealIds, — для денег сделки во входном
 * экране. Правило то же, что у «Связанных договоров» окна сделки (relatedOf в
 * model.ts): договор дочерний к сделке (parent_id) или они связаны в
 * record_links в любую сторону. Здесь оно записано объединением трёх выборок
 * по индексам, а не OR в одном условии: на тысячах сделок условие с OR
 * обходило бы все записи. Видимость — как у карточки: договор, которого
 * зритель не видит, своих денег сделке не отдаёт.
 */
export async function contractsOfDeals(dealIds: number[], viewer: Viewer,
  readScope: { hiddenIds?: readonly number[] } = {}): Promise<Map<number, number[]>> {
  if (!dealIds.length) return new Map();
  const params: unknown[] = [dealIds];
  const scope = recordReadScopeSql(viewer, params, readScope);
  const rows = (await pool.query(`WITH pairs AS (
      SELECT r.parent_id AS deal_id, r.id AS contract_id FROM records r WHERE r.parent_id=ANY($1::bigint[])
      UNION SELECT l.from_id, l.to_id FROM record_links l WHERE l.from_id=ANY($1::bigint[])
      UNION SELECT l.to_id, l.from_id FROM record_links l WHERE l.to_id=ANY($1::bigint[]))
    SELECT DISTINCT p.deal_id, r.id AS contract_id FROM pairs p
      JOIN records r ON r.id=p.contract_id JOIN object_types ot ON ot.id=r.object_type_id AND ot.key='contract'
    WHERE r.deleted_at IS NULL AND r.id<>p.deal_id ${scope}`, params)).rows;
  const map = new Map<number, number[]>();
  for (const row of rows) {
    const deal = Number(row.deal_id);
    map.set(deal, [...(map.get(deal) ?? []), Number(row.contract_id)]);
  }
  return map;
}

/**
 * Какие из карточек ids — договоры в нерабочем этапе («Завершён»): их счета с
 * прошедшим сроком — «сверить с 1С», а не просрочка (жучки №110, №144). Только
 * договор: у сделки нерабочий и «Успешно», а деньги выигранной сделки ждут.
 * Отдельным запросом по первичному ключу, а не в выборке счетов: та выверена
 * по скорости (M2, аудит 16.10.2026), а договора в списке карточек может и не
 * быть — чужой исполнитель, предел выдачи. Наружу — только признак счёта.
 */
export async function closedContracts(ids: number[]): Promise<Set<number>> {
  if (!ids.length) return new Set();
  const rows = (await pool.query(`SELECT r.id FROM records r
      JOIN object_types ot ON ot.id=r.object_type_id AND ot.key='contract'
      JOIN statuses s ON s.id=r.status_id AND s.active=false
    WHERE r.id=ANY($1::bigint[])`, [[...new Set(ids)]])).rows;
  return new Set(rows.map(row => Number(row.id)));
}
