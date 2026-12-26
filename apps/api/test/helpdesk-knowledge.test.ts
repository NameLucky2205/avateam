import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { createPage, duplicatePage, getPage, listPages, movePage, patchPage, setFavorite, updatePage } from '../src/dev/wiki.js';
import { searchWikiPages } from '../src/dev/wiki-search.js';
import { resolveWikiAttachment, storeWikiAttachment } from '../src/files/wiki-attachments.js';
import { resolveWikiImage, storeWikiImage } from '../src/files/wiki-images.js';
import { getHelpdeskKnowledgeAccess, setHelpdeskKnowledgeAccess } from '../src/helpdesk/knowledge-access.js';
import { accountId } from '../src/metamodel.js';
import type { Viewer } from '../src/records.js';
import { testActorId } from './task-fixture.js';

const SLOW = { timeout: 60000 };
const MARK = `HELPDESKKNOWLEDGE${Date.now()}`;
const SETTING = 'helpdesk.knowledge.access';
let acc: number;
let team: number;
let manager: Viewer;
let support: Viewer;
let other: Viewer;
let previous: { value: unknown; updated_at: Date } | undefined;

async function member(name: string): Promise<Viewer> {
  const { rows } = await pool.query<{ id: number }>(
    `INSERT INTO users (account_id, login, name, role, kind) VALUES ($1,$2,$2,'member','staff') RETURNING id`,
    [acc, `${MARK}-${name}`]
  );
  return { userId: rows[0]!.id, role: 'member', isStaff: true };
}

beforeAll(async () => {
  acc = await accountId();
  manager = { userId: await testActorId(), role: 'owner', isStaff: true };
  support = await member('support');
  other = await member('other');
  previous = (await pool.query<{ value: unknown; updated_at: Date }>(
    'SELECT value, updated_at FROM account_settings WHERE account_id = $1 AND key = $2', [acc, SETTING]
  )).rows[0];
  team = (await pool.query<{ id: number }>(
    'INSERT INTO teams (account_id,name) VALUES ($1,$2) RETURNING id', [acc, MARK]
  )).rows[0]!.id;
  await pool.query('INSERT INTO team_members (team_id, user_id) VALUES ($1,$2)', [team, support.userId]);
}, 60000);

afterAll(async () => {
  if (acc == null) return;
  await pool.query('DELETE FROM dev_wiki_pages WHERE account_id = $1 AND title LIKE $2', [acc, `${MARK}%`]);
  if (previous) {
    await pool.query('UPDATE account_settings SET value = $3::jsonb, updated_at = $4 WHERE account_id = $1 AND key = $2',
      [acc, SETTING, JSON.stringify(previous.value), previous.updated_at]);
  } else {
    await pool.query('DELETE FROM account_settings WHERE account_id = $1 AND key = $2', [acc, SETTING]);
  }
  if (team != null) await pool.query('DELETE FROM teams WHERE account_id = $1 AND id = $2', [acc, team]);
  await pool.query('DELETE FROM users WHERE account_id = $1 AND login LIKE $2', [acc, `${MARK}-%`]);
  await pool.end();
}, 60000);

describe('пространство базы знаний техподдержки', () => {
  it('отделяет дерево, поиск и файлы, включая отзыв доступа к прямым ссылкам', SLOW, async () => {
    await setHelpdeskKnowledgeAccess(manager, []);
    const root = await createPage({ title: `${MARK} раздел`, blocks: [], kind: 'folder', space: 'helpdesk' }, manager);
    const article = await createPage({
      title: `${MARK} статья`, parentId: root.id, blocks: [{ type: 'text', html: `<p>${MARK} ответ</p>` }],
    }, manager);
    const general = await createPage({ title: `${MARK} вики`, blocks: [] }, manager);
    const png = Buffer.concat([
      Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'),
      Buffer.from(MARK),
    ]);
    const image = await storeWikiImage(manager, article.id, png, 'инструкция.png');
    const file = await storeWikiAttachment(manager, article.id, Buffer.from(MARK), 'инструкция.txt');

    expect(article).toMatchObject({ space: 'helpdesk', parentId: root.id });
    expect((await listPages(manager)).map(({ id }) => id)).toContain(general.id);
    expect((await listPages(manager)).map(({ id }) => id)).not.toContain(article.id);
    expect(await getPage(article.id, manager)).toBeNull();
    await expect(listPages(support, 'helpdesk')).rejects.toMatchObject({ status: 403 });
    expect(await getPage(article.id, support, 'helpdesk')).toBeNull();
    expect(await resolveWikiAttachment(support, file.key)).toBeNull();
    expect(await resolveWikiImage(support, image.key)).toBeNull();

    await expect(setHelpdeskKnowledgeAccess(support, [team])).rejects.toMatchObject({ status: 403 });
    await expect(setHelpdeskKnowledgeAccess(manager, [Number.MAX_SAFE_INTEGER])).rejects.toMatchObject({ status: 400 });
    await setHelpdeskKnowledgeAccess(manager, [team, team]);
    expect(await getHelpdeskKnowledgeAccess(manager)).toEqual({ canManage: true, canRead: true, teamIds: [team] });
    expect(await getHelpdeskKnowledgeAccess(support)).toEqual({ canManage: false, canRead: true, teamIds: [] });
    expect(await getHelpdeskKnowledgeAccess(other)).toEqual({ canManage: false, canRead: false, teamIds: [] });
    expect((await listPages(support, 'helpdesk')).find(({ id }) => id === article.id))?.toMatchObject({ canEdit: false });
    expect(await getPage(article.id, support, 'helpdesk')).toMatchObject({ title: article.title, canEdit: false });
    expect(await getPage(article.id, other, 'helpdesk')).toBeNull();
    expect(await searchWikiPages(`${MARK} ответ`, support)).toEqual([]);
    expect(await searchWikiPages(`${MARK} ответ`, support, 'helpdesk'))
      .toContainEqual(expect.objectContaining({ id: article.id, title: article.title, kind: 'page', matchedIn: 'text', space: 'helpdesk' }));
    expect(await searchWikiPages(`${MARK} ответ`, other, 'helpdesk')).toEqual([]);
    expect(await resolveWikiAttachment(support, file.key)).not.toBeNull();
    expect(await resolveWikiImage(support, image.key)).not.toBeNull();
    expect(await resolveWikiAttachment(other, file.key)).toBeNull();
    expect(await resolveWikiImage(other, image.key)).toBeNull();
    await expect(storeWikiAttachment(support, article.id, Buffer.from('x'), 'x.txt')).rejects.toMatchObject({ status: 403 });
    await expect(createPage({ title: `${MARK} без прав`, blocks: [], space: 'helpdesk' }, support))
      .rejects.toMatchObject({ status: 403 });
    await expect(setFavorite(article.id, other, true)).rejects.toMatchObject({ status: 404 });
    await expect(duplicatePage(article.id, support)).rejects.toMatchObject({ status: 403 });
    expect(await duplicatePage(article.id, manager)).toMatchObject({ space: 'helpdesk', parentId: root.id });
    await expect(createPage({ ...general, space: 'wiki', parentId: root.id, blocks: [] }, manager)).rejects.toMatchObject({ status: 400 });
    await expect(movePage(general.id, { parentId: root.id }, manager)).rejects.toMatchObject({ status: 400 });
    await expect(patchPage(article.id, { parentId: general.id }, manager)).rejects.toMatchObject({ status: 400 });
    await expect(updatePage(article.id, { title: article.title, parentId: general.id, blocks: [] }, manager))
      .rejects.toMatchObject({ status: 400 });
    await expect(movePage(root.id, { parentId: null, beforeId: general.id }, manager)).rejects.toMatchObject({ status: 400 });

    await patchPage(root.id, { adminOnly: true }, manager);
    expect(await getPage(article.id, support, 'helpdesk')).toBeNull();
    expect(await resolveWikiAttachment(support, file.key)).toBeNull();
    expect(await resolveWikiImage(support, image.key)).toBeNull();
    await patchPage(root.id, { adminOnly: false }, manager);
    await setHelpdeskKnowledgeAccess(manager, []);
    expect(await resolveWikiAttachment(support, file.key)).toBeNull();
    expect(await resolveWikiImage(support, image.key)).toBeNull();
    expect(await getPage(article.id, manager, 'helpdesk')).not.toBeNull();
  });
});
