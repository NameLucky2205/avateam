import type { Db } from '../db.js';

/**
 * Связь договора 1С с договором ERP. Сопоставляем только по двум явным фактам
 * сразу — номеру договора и ИНН контрагента — и только при единственном
 * совпадении с обеих сторон. Название, сумма и дата в сопоставлении не участвуют.
 */

/** «№ В-42 от 25.02.2019» и «в-42» дают один ключ «В-42». */
export function contractNumberKey(value: string | null | undefined): string | null {
  if (!value) return null;
  const upper = value.toUpperCase().replace(/Ё/g, 'Е');
  const withoutDate = upper.split(/\sОТ\s/)[0] ?? '';
  const key = withoutDate.replace(/[\s№#]/g, '');
  return key || null;
}

export function innKey(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const digits = value.trim();
  return /^\d{10}(\d{2})?$/.test(digits) ? digits : null;
}

export interface MatchSide { id: string | number; number: string | null; inn: string | null }

/** Пары «внешний договор → запись ERP», однозначные в обе стороны. */
export function matchContracts(external: MatchSide[], erp: MatchSide[]): Map<string, number> {
  const keyOf = (side: MatchSide): string | null => {
    const number = contractNumberKey(side.number);
    const inn = innKey(side.inn);
    return number && inn ? `${number}|${inn}` : null;
  };
  const group = (sides: MatchSide[]): Map<string, MatchSide[]> => {
    const map = new Map<string, MatchSide[]>();
    for (const side of sides) {
      const key = keyOf(side);
      if (key) map.set(key, [...(map.get(key) ?? []), side]);
    }
    return map;
  };
  const erpByKey = group(erp);
  const result = new Map<string, number>();
  for (const [key, sources] of group(external)) {
    const targets = erpByKey.get(key);
    if (sources.length === 1 && targets?.length === 1) result.set(String(sources[0]!.id), Number(targets[0]!.id));
  }
  return result;
}

/**
 * Пересчитывает связи на каждой синхронизации: контрагента — по единственной
 * записи ERP с тем же ИНН, договор — по matchContracts. Связь, которую правило
 * больше не подтверждает, снимается.
 *
 * Договор, о котором решил человек (manual_linked_at задан: привязал или
 * отвязал вручную), не трогаем: раньше пересчёт раз в час затёр бы любую
 * ручную привязку, и её негде было держать.
 */
export async function linkOnecContracts(db: Db, accountId: number, sourceKey: string): Promise<void> {
  // Один проход по справочнику ИНН вместо подзапроса на каждый документ:
  // коррелированный вариант на 9 тыс. документов шёл минутами.
  await db.query(`WITH unique_inn AS (
      SELECT r.data->>'inn' AS inn, min(r.id) AS id
      FROM records r JOIN object_types ot ON ot.id=r.object_type_id AND ot.key='counterparty'
      WHERE r.account_id=$1 AND r.deleted_at IS NULL AND r.data ? 'inn'
      GROUP BY 1 HAVING count(*)=1)
    UPDATE document_workflow_external_documents d SET counterparty_id=m.cp
    FROM (SELECT d2.id, u.id AS cp FROM document_workflow_external_documents d2
      LEFT JOIN unique_inn u ON u.inn=d2.payload->>'counterpartyInn'
      WHERE d2.account_id=$1 AND d2.provider='onec' AND d2.source_key=$2) m
    WHERE d.id=m.id AND d.counterparty_id IS DISTINCT FROM m.cp`, [accountId, sourceKey]);
  const external = (await db.query<{ id: string; number: string | null; inn: string | null }>(
    `SELECT external_id AS id, number, payload->>'counterpartyInn' AS inn FROM document_workflow_external_documents
     WHERE account_id=$1 AND provider='onec' AND source_key=$2 AND kind='contract' AND state<>'not_in_latest_sync'
       AND manual_linked_at IS NULL`,
    [accountId, sourceKey])).rows;
  const erp = (await db.query<{ id: number; number: string | null; inn: string | null }>(
    `SELECT r.id, r.data->>'number' AS number, cp.data->>'inn' AS inn
     FROM records r JOIN object_types ot ON ot.id=r.object_type_id AND ot.key='contract'
     LEFT JOIN records cp ON cp.id=r.counterparty_id AND cp.deleted_at IS NULL
     WHERE r.account_id=$1 AND r.deleted_at IS NULL`, [accountId])).rows;
  const links = [...matchContracts(external, erp)].map(([externalId, recordId]) => ({ externalId, recordId }));
  await db.query(`UPDATE document_workflow_external_documents d SET record_id=m."recordId"
    FROM (SELECT d2.id, x."recordId" FROM document_workflow_external_documents d2
      LEFT JOIN jsonb_to_recordset($3::jsonb) AS x("externalId" text, "recordId" bigint) ON x."externalId"=d2.external_id
      WHERE d2.account_id=$1 AND d2.provider='onec' AND d2.source_key=$2 AND d2.kind='contract') m
    WHERE d.id=m.id AND d.manual_linked_at IS NULL`, [accountId, sourceKey, JSON.stringify(links)]);
}
