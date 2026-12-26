import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { pool } from '../src/db.js';
import {
  createDataTag, updateDataTag, deleteDataTag, addEntry, deleteEntry,
  getSummariesForRecord,
} from '../src/data-tags/model.js';
import { createTestTask, testActorId } from './task-fixture.js';

/**
 * Пересчёт сводки метки данных при правке её конфигурации.
 *
 * Регресс: сводка лежит в кэше (data_tag_summaries) и пересчитывалась только
 * при правке СТРОК данных. Правка самой формулы кэш не трогала — запись
 * бесконечно показывала результат ПРЕЖНЕЙ формулы под прежними ключами.
 * Человек менял «сумму» на «среднее», сохранял, и на карточке ничего не
 * происходило: ни новых ключей, ни новых цифр.
 */
const MARK = `DTAG-${Date.now()}`;

let actorId: number;
let recordId: number;
let tagId: number;
let tagKey: string;

async function summary(): Promise<Record<string, number> | undefined> {
  return (await getSummariesForRecord(recordId))[tagKey];
}

beforeAll(async () => {
  actorId = await testActorId();
  recordId = (await createTestTask(`${MARK}-запись`) as { id: number }).id;

  const tag = await createDataTag({
    name: `${MARK}-расходы`,
    appliesTo: ['task'],
    fields: [
      { key: 'amount', label: 'Сумма', type: 'number' },
      { key: 'hours', label: 'Часы', type: 'number' },
    ],
    summaryConfig: { itogo: { fn: 'sum', field: 'amount' } },
  });
  tagId = tag.id;
  tagKey = tag.key;

  await addEntry(recordId, tagId, { amount: 100, hours: 3 }, actorId);
  await addEntry(recordId, tagId, { amount: 250, hours: 5 }, actorId);
});

afterAll(async () => {
  await deleteDataTag(tagId).catch(() => undefined);
  await pool.query('DELETE FROM record_actions WHERE record_id = $1', [recordId]);
  await pool.query('DELETE FROM records WHERE id = $1', [recordId]);
});

describe('сводка метки данных', () => {
  it('считается по строкам данных', async () => {
    expect(await summary()).toEqual({ itogo: 350 });
  });

  it('правка формулы сразу доходит до записи', async () => {
    await updateDataTag(tagId, {
      summaryConfig: {
        chasy: { fn: 'sum', field: 'hours' },
        srednee: { fn: 'avg', field: 'amount' },
      },
    });

    // Ключа прежней формулы больше нет — иначе на карточке остались бы
    // две цифры: старая и новая.
    expect(await summary()).toEqual({ chasy: 8, srednee: 175 });
  });

  it('пустая формула очищает сводку, а не оставляет прежнюю', async () => {
    await updateDataTag(tagId, { summaryConfig: {} });
    expect(await summary()).toEqual({});
  });

  it('запись без строк данных тоже приводится в порядок', async () => {
    await updateDataTag(tagId, { summaryConfig: { itogo: { fn: 'sum', field: 'amount' } } });
    expect(await summary()).toEqual({ itogo: 350 });

    // Убираем все строки: сводка обнуляется…
    const entries = (await pool.query(
      'SELECT id FROM data_tag_entries WHERE data_tag_id = $1 AND record_id = $2',
      [tagId, recordId]
    )).rows as { id: number }[];
    for (const e of entries) await deleteEntry(recordId, Number(e.id), actorId);
    expect(await summary()).toEqual({ itogo: 0 });

    // …и правка формулы у такой записи тоже обязана дойти.
    await updateDataTag(tagId, { summaryConfig: { skolko: { fn: 'count' } } });
    expect(await summary()).toEqual({ skolko: 0 });
  });
});
