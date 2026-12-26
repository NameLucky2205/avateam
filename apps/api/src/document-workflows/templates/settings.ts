// «Наша сторона» для договоров: какая карточка контрагента — наша организация,
// ставка НДС и город заключения. Хранится в account_settings, как правила
// агентов и распределение обращений.
//
// НДС — настройка, а не константа: с 2026 года общая ставка 22 %, на УСН —
// 5 или 7 %, а кто-то работает без НДС. null — «НДС не облагается»; поле не
// задано — договор с {{contract.vat_text}} не сформируется, пока ставку не
// укажут: подставить в договор чужую ставку хуже, чем попросить заполнить.

import { z } from 'zod';
import { pool } from '../../db.js';
import { saveAccountSetting } from '../../account-settings-audit.js';
import { accountId } from '../../metamodel.js';

const KEY = 'documents.defaults';

export const documentDefaultsSchema = z.object({
  ownPartyId: z.number().int().positive().nullable().default(null),
  vatRate: z.number().int().min(0).max(100).nullable().optional(),
  city: z.string().trim().max(100).default(''),
}).strict();
export type DocumentDefaults = z.infer<typeof documentDefaultsSchema>;

export async function getDocumentDefaults(): Promise<DocumentDefaults> {
  const row = (await pool.query('SELECT value FROM account_settings WHERE account_id = $1 AND key = $2',
    [await accountId(), KEY])).rows[0];
  const parsed = documentDefaultsSchema.safeParse(row?.value ?? {});
  return parsed.success ? parsed.data : documentDefaultsSchema.parse({});
}

/** Сохранить. Карточка нашей организации должна существовать и быть контрагентом. */
export async function saveDocumentDefaults(input: DocumentDefaults): Promise<DocumentDefaults> {
  const value = documentDefaultsSchema.parse(input);
  if (value.ownPartyId) {
    const row = (await pool.query(`SELECT 1 FROM records r JOIN object_types ot ON ot.id = r.object_type_id
      WHERE r.id = $1 AND r.deleted_at IS NULL AND ot.key = 'counterparty'`, [value.ownPartyId])).rows[0];
    if (!row) throw Object.assign(new Error('Выберите карточку контрагента — нашу организацию'), { status: 400 });
  }
  await saveAccountSetting(await accountId(), KEY, value);
  return value;
}
