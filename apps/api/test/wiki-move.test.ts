import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { createPage, movePage } from '../src/dev/wiki.js';
import type { Viewer } from '../src/records.js';
import { testActorId } from './task-fixture.js';

/**
 * Перенос статьи вики с местом среди соседей (жучок №80, задача №60673).
 *
 * Было: дерево умело только «вложить внутрь», поднять подстатью или поставить
 * её между соседями было нельзя. Проверяем SQL переноса: соседи нового родителя
 * перенумеровываются подряд, узел встаёт перед названным соседом, кольца и
 * чужие соседи отвергаются.
 */
const MARK = `WIKI-MOVE-${Date.now()}`;
const SLOW = { timeout: 60000 };
let acc: number;
let actorId: number;
/** Владелец аккаунта: права на вики (GitLab #134) здесь не предмет проверки. */
let actor: Viewer;

async function page(title: string, parentId: number | null = null): Promise<number> {
  const row = await createPage({ title: `${MARK} ${title}`, blocks: [], parentId }, actor);
  return row.id;
}

/** Дети родителя в порядке дерева: position, затем id. */
async function childrenOf(parentId: number): Promise<number[]> {
  const { rows } = await pool.query(
    `SELECT id FROM dev_wiki_pages WHERE account_id = $1 AND parent_id = $2 ORDER BY position, id`,
    [acc, parentId]
  );
  return rows.map((r: { id: number }) => r.id);
}

async function parentOf(id: number): Promise<number | null> {
  const { rows } = await pool.query(
    'SELECT parent_id AS "parentId" FROM dev_wiki_pages WHERE id = $1 AND account_id = $2', [id, acc]
  );
  return (rows[0] as { parentId: number | null }).parentId;
}

beforeAll(async () => {
  acc = await accountId();
  actorId = await testActorId();
  actor = { userId: actorId, role: 'owner', isStaff: true };
});

afterAll(async () => {
  await pool.query('DELETE FROM dev_wiki_pages WHERE account_id = $1 AND title LIKE $2', [acc, `${MARK}%`]);
});

describe('movePage', () => {
  it('ставит узел перед соседом и перенумеровывает ветку подряд', SLOW, async () => {
    const root = await page('корень');
    const a = await page('A', root);
    const b = await page('B', root);
    const c = await page('C', root);

    expect(await movePage(c, { parentId: root, beforeId: a }, actor)).toBe(true);

    expect(await childrenOf(root)).toEqual([c, a, b]);
    const { rows } = await pool.query(
      'SELECT position FROM dev_wiki_pages WHERE parent_id = $1 AND account_id = $2 ORDER BY position',
      [root, acc]
    );
    expect(rows.map((r: { position: number }) => r.position)).toEqual([0, 1, 2]);
  });

  it('поднимает подстатью уровнем выше — сразу за бывшим родителем', SLOW, async () => {
    const top = await page('верх');
    const parent = await page('родитель', top);
    const after = await page('сосед родителя', top);
    const child = await page('подстатья', parent);

    expect(await movePage(child, { parentId: top, beforeId: after }, actor)).toBe(true);

    expect(await parentOf(child)).toBe(top);
    expect(await childrenOf(top)).toEqual([parent, child, after]);
    expect(await childrenOf(parent)).toEqual([]);
  });

  it('без соседа — в конец новой ветки', SLOW, async () => {
    const root = await page('ветка');
    const a = await page('A', root);
    const stray = await page('пришлая');

    expect(await movePage(stray, { parentId: root, beforeId: null }, actor)).toBe(true);

    expect(await childrenOf(root)).toEqual([a, stray]);
  });

  it('не вкладывает в себя и в своего потомка', SLOW, async () => {
    const top = await page('предок');
    const kid = await page('потомок', top);

    await expect(movePage(top, { parentId: kid, beforeId: null }, actor)).rejects.toMatchObject({ status: 400 });
    await expect(movePage(top, { parentId: top, beforeId: null }, actor)).rejects.toMatchObject({ status: 400 });
    expect(await parentOf(top)).toBeNull();
  });

  it('сосед из другой ветки — отказ, а не перенос наугад', SLOW, async () => {
    const one = await page('ветка 1');
    const two = await page('ветка 2');
    const inTwo = await page('в ветке 2', two);
    const moving = await page('переносимая', one);

    await expect(movePage(moving, { parentId: one, beforeId: inTwo }, actor)).rejects.toMatchObject({ status: 400 });
    expect(await parentOf(moving)).toBe(one);
  });

  it('несуществующая страница — false, несуществующий родитель — 400', SLOW, async () => {
    const lone = await page('одинокая');

    expect(await movePage(2_000_000_000, { parentId: null }, actor)).toBe(false);
    await expect(movePage(lone, { parentId: 2_000_000_000 }, actor)).rejects.toMatchObject({ status: 400 });
  });
});
