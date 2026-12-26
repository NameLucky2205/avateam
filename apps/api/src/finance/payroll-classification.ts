import { z } from 'zod';
import { currentAccountId, pool } from '../db.js';
import { financeMonth } from './control-review.js';

const label = z.enum(['bonus', 'other']);
type Label = z.infer<typeof label>;
export const classificationSchema = z.object({
  month: financeMonth, code: z.string().regex(/^[0-9a-f]{12}$/),
  classification: label.nullable(), previous: label.nullable(),
}).strict().refine(v => v.classification !== v.previous, 'Выберите новое назначение вида начисления');

function accountId() {
  const account = currentAccountId();
  if (!account) throw Object.assign(new Error('Нет контекста аккаунта'), { status: 401 });
  return account;
}

export async function payrollLabels() {
  const { rows } = await pool.query<{ type_code: string; classification: Label }>(
    'SELECT type_code, classification FROM fin_payroll_types WHERE account_id=$1', [accountId()],
  );
  return new Map(rows.map(r => [r.type_code, r.classification]));
}

// Каждый код уже включает адрес базы. Отметка действует во всех месяцах
// этой базы. Конкурирующее изменение другим владельцем не перезаписываем.
export async function setPayrollLabel(input: z.infer<typeof classificationSchema>, userId: number) {
  const key = [accountId(), input.code];
  let result;
  if (input.classification === null) {
    result = await pool.query(
      'DELETE FROM fin_payroll_types WHERE account_id=$1 AND type_code=$2 AND classification=$3',
      [...key, input.previous],
    );
  } else if (input.previous === null) {
    result = await pool.query(
      `INSERT INTO fin_payroll_types (account_id,type_code,classification,updated_by)
       VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [...key, input.classification, userId]);
  } else {
    result = await pool.query(
      `UPDATE fin_payroll_types SET classification=$3, updated_by=$4, updated_at=clock_timestamp()
       WHERE account_id=$1 AND type_code=$2 AND classification=$5`,
      [...key, input.classification, userId, input.previous],
    );
  }
  if (result.rowCount !== 1) throw Object.assign(new Error('Вид начисления уже изменён. Обновите отчёт.'), { status: 409 });
  return { ok: true };
}
