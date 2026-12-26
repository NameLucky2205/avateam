// Присвоение номера договору по правилу шаблона.
//
// Входящие договоры не перенумеровываем: номер в карточке есть — он и
// остаётся (идемпотентно). Пусто — берём следующий из счётчика серии и года.
// Счётчик стартует после максимального уже существующего номера этой серии:
// иначе первый автоматический номер совпал бы с набранным когда-то руками, а
// по номеру 1С связывает договор со счетами. Пропуск номера допустим, повтор —
// нет: поэтому номер пишется обычным обновлением карточки (история, noDup).
// Сделка получает номер и по шаблону договора (жучок №202) — значит, занятые
// номера смотрим и у договоров (templateTypesFor), иначе набранный когда-то
// руками номер договора выдали бы сделке второй раз.

import { templateTypesFor } from '@avateam/shared';
import { pool, tx } from '../../db.js';
import { accountId } from '../../metamodel.js';
import { updateRecord, type Viewer } from '../../records.js';
import { counterYear, formatContractNumber, maxExistingSeq, ruleNeedsSeries } from './numbering.js';
import { templatesError, type TemplateSettings } from './store.js';

/**
 * Ключ счётчика — серия, только если она попадает в номер. Серия, заданная при
 * правиле без {серия}, на номер не влияет; заведи она свой счётчик, «001/26»
 * выдали бы дважды — по счётчику «» и по счётчику «У».
 */
function counterSeries(settings: TemplateSettings): string {
  return ruleNeedsSeries(settings.numberRule) ? settings.series : '';
}

/** Следующий номер серии (пишет в счётчик). */
async function nextSeq(settings: TemplateSettings, year: number, objectTypeKey: string): Promise<number> {
  const acc = await accountId();
  const series = counterSeries(settings);
  const counterKeyYear = counterYear(settings.numberRule, year);
  const existing = (await pool.query(`SELECT r.data->>'number' AS number FROM records r
      JOIN object_types ot ON ot.id = r.object_type_id
     WHERE ot.key = ANY($1::text[]) AND r.deleted_at IS NULL AND COALESCE(r.data->>'number', '') <> ''`, [templateTypesFor(objectTypeKey)])).rows
    .map((r) => r.number as string);
  const start = maxExistingSeq(settings.numberRule, settings.series, year, existing);
  return tx(async (c) => {
    await c.query(`INSERT INTO document_number_counters (account_id, series, year, last_value) VALUES ($1, $2, $3, $4)
      ON CONFLICT (account_id, series, year) DO NOTHING`, [acc, series, counterKeyYear, start]);
    // Если номера набрали руками после создания счётчика — догоняем их, а не повторяем.
    const row = (await c.query(`UPDATE document_number_counters SET last_value = GREATEST(last_value, $4) + 1
      WHERE account_id = $1 AND series = $2 AND year = $3 RETURNING last_value`, [acc, series, counterKeyYear, start])).rows[0];
    return Number(row.last_value);
  });
}

/** Каким будет номер, не трогая счётчик, — для предпросмотра «будет присвоен У-015/26». */
export async function previewNumber(settings: TemplateSettings, year: number, objectTypeKey: string, month?: number): Promise<string | null> {
  if (!settings.series && ruleNeedsSeries(settings.numberRule)) return null;
  const existing = (await pool.query(`SELECT r.data->>'number' AS number FROM records r
      JOIN object_types ot ON ot.id = r.object_type_id WHERE ot.key = ANY($1::text[]) AND r.deleted_at IS NULL`, [templateTypesFor(objectTypeKey)])).rows
    .map((r) => r.number as string | null);
  const counter = (await pool.query(`SELECT last_value FROM document_number_counters WHERE series = $1 AND year = $2`,
    [counterSeries(settings), counterYear(settings.numberRule, year)])).rows[0];
  const seq = Math.max(Number(counter?.last_value ?? 0), maxExistingSeq(settings.numberRule, settings.series, year, existing)) + 1;
  return formatContractNumber(settings.numberRule, { series: settings.series, seq, year, month });
}

/** Ключ блокировки номера карточки: одна на запись, а не на всю таблицу. */
const numberLockKey = (recordId: number): string => `contract-number:${recordId}`;

/**
 * Присвоить номер карточке, если его нет. Возвращает номер карточки — старый
 * или новый. Права — права на правку записи: updateRecord их и проверит.
 *
 * Было: номер карточки брали из данных, прочитанных до формирования (и глазами
 * формирующего — без прав на поле «Номер» он видел пусто), а писали без
 * блокировки. Два одновременных «Сформировать» брали из счётчика два номера:
 * договор уходил с одним, в карточке оставался другой (аудит 16.10.2026).
 * Стало: в транзакции берём блокировку записи и перечитываем номер из базы
 * целиком, без фильтра прав; второй дождётся первого и вернёт его номер.
 *
 * Почему advisory-блокировка, а не SELECT … FOR UPDATE: номер пишет
 * updateRecord (история, проверки прав) своей транзакцией на другом
 * соединении. Строка, запертая FOR UPDATE здесь, заперла бы его UPDATE, а мы
 * ждали бы его — взаимная блокировка, которую Postgres не увидит: второе
 * ожидание идёт в приложении. Advisory-блокировку UPDATE строки не ждёт.
 */
export async function assignNumber(record: { id: number; objectTypeKey: string },
  settings: TemplateSettings, year: number, viewer: Viewer, month?: number): Promise<string> {
  return tx(async (c) => {
    await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [numberLockKey(record.id)]);
    const stored = (await c.query(`SELECT data->>'number' AS number FROM records WHERE id = $1`, [record.id])).rows[0];
    const current = typeof stored?.number === 'string' ? stored.number.trim() : '';
    if (current) return current;
    if (!settings.series && ruleNeedsSeries(settings.numberRule)) {
      templatesError('У шаблона не задана серия номера — укажите её в настройках шаблона');
    }
    const seq = await nextSeq(settings, year, record.objectTypeKey);
    const number = formatContractNumber(settings.numberRule, { series: settings.series, seq, year, month });
    await updateRecord(record.id, { data: { number } }, viewer.userId);
    return number;
  });
}
