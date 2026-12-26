import { pool, type Db } from '../db.js';
export async function writtenOffByInvoice(ids: readonly number[], db: Db = pool): Promise<Map<number, number>> {
  if (!ids.length) return new Map();
  const rows = (await db.query("SELECT invoice_id,writeoff_amount FROM crm_collections WHERE invoice_id=ANY($1::bigint[]) AND stage='written_off'", [[...ids]])).rows;
  return new Map(rows.map(row => [Number(row.invoice_id), Number(row.writeoff_amount)]));
}
