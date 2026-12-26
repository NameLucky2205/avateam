import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { pool } from '../src/db.js';
import { createView, listViews } from '../src/views.js';
import { testActorId } from './task-fixture.js';

/**
 * «Мои фильтры» (жучок №152): одинаковые названия разрешались — после двух
 * сохранений в списке стояли два фильтра с одним именем, и какой из них
 * какой, понять было нельзя. Правка шла «создать, потом удалить» двумя
 * запросами — фильтр с прежним названием не пропустила бы сама проверка.
 */
const MARK = `VIEWS${Date.now()}`;
const SLOW = { timeout: 60000 };
let userId: number;

beforeAll(async () => { userId = await testActorId(); });

afterAll(async () => {
  await pool.query('DELETE FROM saved_views WHERE user_id=$1 AND name LIKE $2', [userId, `${MARK}%`]);
});

const status = async (p: Promise<unknown>): Promise<number | undefined> => {
  try { await p; return undefined; } catch (e) { return (e as { status?: number }).status; }
};

describe('сохранённые фильтры: названия без дублей', () => {
  it('второй фильтр с тем же названием (регистр и пробелы не важны) — 409', SLOW, async () => {
    await createView(userId, { name: `${MARK} без исполнителя`, objectTypeKey: 'deal', conditions: { unassigned: true } });
    expect(await status(createView(userId, { name: `  ${MARK} БЕЗ исполнителя `, objectTypeKey: 'deal', conditions: {} }))).toBe(409);
    const names = (await listViews(userId, 'deal')).map((v) => v.name).filter((n) => n.startsWith(MARK));
    expect(names).toEqual([`${MARK} без исполнителя`]);
  });

  it('то же название в другом разделе — можно', SLOW, async () => {
    expect(await status(createView(userId, { name: `${MARK} без исполнителя`, objectTypeKey: 'task', conditions: {} }))).toBeUndefined();
  });

  it('правка с прежним названием заменяет фильтр одной операцией', SLOW, async () => {
    const old = await createView(userId, { name: `${MARK} правка`, objectTypeKey: 'deal', conditions: { mine: true } });
    const next = await createView(userId, { name: `${MARK} правка`, objectTypeKey: 'deal', conditions: { mine: false }, replaces: old.id });
    const mine = (await listViews(userId, 'deal')).filter((v) => v.name === `${MARK} правка`);
    expect(mine.map((v) => v.id)).toEqual([next.id]);
    expect(mine[0]?.conditions).toEqual({ mine: false });
  });
});
