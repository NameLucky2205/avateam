// Жучок №238, GitLab #194: комментарии читателей к странице вики.
// На живой базе: комментирует тот, кто видит страницу (и с доступом «только
// просмотр»); не допущенный не видит ни страницы, ни комментариев; свой
// комментарий правит автор, удаляют автор, автор страницы и администратор.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import type { Viewer } from '../src/records.js';
import { createPage, deletePage, updatePage } from '../src/dev/wiki.js';
import { setWikiAccess } from '../src/dev/wiki-page-access.js';
import { addWikiComment, deleteWikiComment, editWikiComment, listWikiComments } from '../src/dev/wiki-comments.js';
import { testActorId } from './task-fixture.js';

const SLOW = { timeout: 60000 };
const MARK = `WIKICOMM${Date.now()}`;
const users: number[] = [];
let acc = 0;
let admin: Viewer;
let author: Viewer;
let reader: Viewer;
let stranger: Viewer;
let client: Viewer;

async function person(login: string, kind: 'staff' | 'client' = 'staff'): Promise<Viewer> {
  const id = Number((await pool.query(
    `INSERT INTO users (account_id, login, name, role, kind) VALUES ($1, $2, $2, 'member', $3) RETURNING id`,
    [acc, `${MARK}-${login}`, kind]
  )).rows[0].id);
  users.push(id);
  return { userId: id, role: 'member', isStaff: kind === 'staff' };
}

async function page(title: string, by: Viewer, parentId: number | null = null): Promise<number> {
  return Number((await createPage({ title: `${MARK} ${title}`, blocks: [], parentId, kind: 'page' }, by)).id);
}

beforeAll(async () => {
  acc = await accountId();
  admin = { userId: await testActorId(), role: 'owner', isStaff: true };
  author = await person('author');
  reader = await person('reader');
  stranger = await person('stranger');
  client = await person('client', 'client');
}, 60000);

afterAll(async () => {
  await pool.query('DELETE FROM dev_wiki_pages WHERE account_id = $1 AND title LIKE $2', [acc, `${MARK}%`]);
  await pool.query('DELETE FROM users WHERE id = ANY($1::bigint[])', [users]);
  await pool.end();
}, 60000);

describe('комментарии к странице вики', () => {
  it('читатель с «просмотром» не правит страницу, но комментирует её; автор видит комментарий', SLOW, async () => {
    const doc = await page('Регламент с вопросами', author);
    await setWikiAccess(doc, { mode: 'restricted', grants: [{ userId: reader.userId, level: 'view' }] }, author);

    await expect(updatePage(doc, { title: `${MARK} взлом`, blocks: [] }, reader)).rejects.toMatchObject({ status: 403 });
    const added = await addWikiComment(doc, { text: 'В пункте 3 устарел срок' }, reader);
    expect(added).toMatchObject({ pageId: doc, authorId: reader.userId, text: 'В пункте 3 устарел срок', editedAt: null, canEdit: true, canDelete: true });
    expect(added.authorName).toContain('reader');

    const seen = await listWikiComments(doc, author);
    expect(seen).toHaveLength(1);
    // Автор страницы чужой комментарий не правит, но убрать может.
    expect(seen[0]).toMatchObject({ id: added.id, canEdit: false, canDelete: true });
  });

  it('не допущенному и клиенту комментарии закрытой страницы не отдаются и не пишутся', SLOW, async () => {
    const doc = await page('Закрытая с перепиской', author);
    await setWikiAccess(doc, { mode: 'restricted', grants: [{ userId: reader.userId, level: 'view' }] }, author);
    const c = await addWikiComment(doc, { text: 'Только для своих' }, reader);

    await expect(listWikiComments(doc, stranger)).rejects.toMatchObject({ status: 404 });
    await expect(addWikiComment(doc, { text: 'снаружи' }, stranger)).rejects.toMatchObject({ status: 404 });
    await expect(editWikiComment(c.id, { text: 'подмена' }, stranger)).rejects.toMatchObject({ status: 404 });
    await expect(deleteWikiComment(c.id, stranger)).rejects.toMatchObject({ status: 404 });
    await expect(listWikiComments(doc, client)).rejects.toMatchObject({ status: 403 });
    await expect(addWikiComment(doc, { text: 'клиент' }, client)).rejects.toMatchObject({ status: 403 });

    // Доступ отозвали — свой комментарий автору комментария тоже больше не виден.
    await setWikiAccess(doc, { mode: 'restricted', grants: [] }, author);
    await expect(listWikiComments(doc, reader)).rejects.toMatchObject({ status: 404 });
    await expect(editWikiComment(c.id, { text: 'после отзыва' }, reader)).rejects.toMatchObject({ status: 404 });
    expect((await listWikiComments(doc, author))[0].text).toBe('Только для своих');
  });

  it('комментарии идут по времени; правит только автор комментария, правка помечается', SLOW, async () => {
    const doc = await page('Открытая с обсуждением', author);
    const first = await addWikiComment(doc, { text: 'Первый' }, stranger);
    const second = await addWikiComment(doc, { text: 'Второй' }, reader);
    expect((await listWikiComments(doc, admin)).map((c) => c.text)).toEqual(['Первый', 'Второй']);

    await expect(editWikiComment(first.id, { text: 'чужая правка' }, reader)).rejects.toMatchObject({ status: 403 });
    await expect(editWikiComment(first.id, { text: 'правка автора страницы' }, author)).rejects.toMatchObject({ status: 403 });
    await expect(editWikiComment(first.id, { text: 'правка администратора' }, admin)).rejects.toMatchObject({ status: 403 });

    const edited = await editWikiComment(first.id, { text: 'Первый, уточнённый' }, stranger);
    expect(edited.text).toBe('Первый, уточнённый');
    expect(edited.editedAt).not.toBeNull();
    expect((await listWikiComments(doc, reader)).find((c) => c.id === second.id)).toMatchObject({ canEdit: true, canDelete: true });
    expect((await listWikiComments(doc, reader)).find((c) => c.id === first.id)).toMatchObject({ canEdit: false, canDelete: false });
  });

  it('удаляют автор комментария, автор страницы и администратор; посторонний читатель — нет', SLOW, async () => {
    const doc = await page('Страница с уборкой', author);
    const mine = await addWikiComment(doc, { text: 'Свой' }, reader);
    const byStranger = await addWikiComment(doc, { text: 'От коллеги' }, stranger);
    const third = await addWikiComment(doc, { text: 'Третий' }, stranger);

    await expect(deleteWikiComment(byStranger.id, reader)).rejects.toMatchObject({ status: 403 });
    await deleteWikiComment(mine.id, reader);
    await deleteWikiComment(byStranger.id, author);
    await deleteWikiComment(third.id, admin);
    expect(await listWikiComments(doc, author)).toEqual([]);
    await expect(deleteWikiComment(third.id, admin)).rejects.toMatchObject({ status: 404 });
  });

  it('двадцать комментариев за минуту от одного человека — и следующий получает 429', SLOW, async () => {
    const doc = await page('Страница с частым гостем', author);
    const hasty = await person('hasty');
    await pool.query(
      `INSERT INTO dev_wiki_comments (account_id, page_id, author_id, body)
       SELECT $1, $2, $3, 'реплика ' || n FROM generate_series(1, 20) AS n`,
      [acc, doc, hasty.userId]
    );
    await expect(addWikiComment(doc, { text: 'двадцать первая' }, hasty)).rejects.toMatchObject({ status: 429 });
    // Другому человеку та же страница открыта: ограничение личное.
    expect((await addWikiComment(doc, { text: 'спокойный вопрос' }, reader)).text).toBe('спокойный вопрос');
    expect(await listWikiComments(doc, author)).toHaveLength(21);
  });

  it('пароль в комментарии не сохраняется; удаление страницы уносит её комментарии', SLOW, async () => {
    const doc = await page('Страница под удаление', author);
    await expect(addWikiComment(doc, { text: 'пароль: Qwerty12345!' }, reader)).rejects.toMatchObject({ status: 400 });
    await expect(addWikiComment(doc, { text: 'пароль: Qwerty12345!' }, admin)).rejects.toMatchObject({ status: 400 });
    const c = await addWikiComment(doc, { text: 'Обычный вопрос' }, reader);
    const fakeGhToken = ['ghp', 'abcdefghijklmnop123456'].join('_');
    await expect(editWikiComment(c.id, { text: `token: ${fakeGhToken}` }, reader)).rejects.toMatchObject({ status: 400 });

    expect(await deletePage(doc, author)).toBe(true);
    const left = (await pool.query('SELECT count(*)::int AS n FROM dev_wiki_comments WHERE page_id = $1', [doc])).rows[0].n;
    expect(left).toBe(0);
    await expect(listWikiComments(doc, author)).rejects.toMatchObject({ status: 404 });
  });
});
