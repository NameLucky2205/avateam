// Настройки интерфейса пользователя: тема, акцент, порядок разделов в шапке,
// выбранная команда. Хранятся строкой на пользователя (user_ui_prefs.prefs).
//
// Почему на сервере, а не только в браузере: настройки вида — часть рабочего
// места, а не свойство вкладки. На другом устройстве человек получал вид по
// умолчанию, а выбранная команда слетала после каждого обновления страницы.
//
// Значения не разбираем по полям: набор настроек меняется чаще, чем схема, и
// смысл им придаёт фронт. Ограничиваем только размер — чтобы через настройки
// нельзя было положить в базу мегабайты.

import { pool } from './db.js';
import { accountId } from './metamodel.js';

/** Потолок размера настроек: это вид интерфейса, а не хранилище данных. */
const MAX_PREFS_BYTES = 16 * 1024;

export type UiPrefs = Record<string, unknown>;

export async function getUiPrefs(userId: number): Promise<UiPrefs> {
  const acc = await accountId();
  const row = (await pool.query(
    "SELECT prefs - 'holidayThemes' AS prefs FROM user_ui_prefs WHERE account_id = $1 AND user_id = $2",
    [acc, userId]
  )).rows[0] as { prefs: UiPrefs } | undefined;
  return row?.prefs ?? {};
}

/**
 * Слить присланные настройки с сохранёнными: фронт шлёт только то, что менял,
 * и правка темы не должна стирать порядок разделов.
 */
export async function patchUiPrefs(userId: number, patch: unknown): Promise<UiPrefs> {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw Object.assign(new Error('Настройки должны быть объектом'), { status: 400 });
  }
  // Значки видят коллеги, поэтому их можно задать только через схему активного праздника.
  if (Object.hasOwn(patch, 'holidayThemes')) {
    throw Object.assign(new Error('Откройте настройки праздника, чтобы выбрать оформление'), { status: 400 });
  }
  const json = JSON.stringify(patch);
  if (Buffer.byteLength(json, 'utf8') > MAX_PREFS_BYTES) {
    throw Object.assign(new Error('Слишком большие настройки интерфейса'), { status: 400 });
  }
  const acc = await accountId();
  const row = (await pool.query(
    `INSERT INTO user_ui_prefs (account_id, user_id, prefs)
     VALUES ($1, $2, $3::jsonb)
     ON CONFLICT (account_id, user_id)
     DO UPDATE SET prefs = user_ui_prefs.prefs || EXCLUDED.prefs, updated_at = now()
     RETURNING prefs - 'holidayThemes' AS prefs`,
    [acc, userId, json]
  )).rows[0] as { prefs: UiPrefs };
  return row.prefs;
}
