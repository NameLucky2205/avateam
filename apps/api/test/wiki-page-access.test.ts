// GitLab #194, жучки №238, №243: доступ к странице и папке вики по списку.
// На живой базе: закрытая списком ветка видна автору, допущенным людям и
// командам и администратору; остальным её нет ни в дереве, ни по ссылке, ни в
// поиске, ни в файлах. «Правка» по списку даёт править, но не раздавать доступ.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import type { Viewer } from '../src/records.js';
import {
  createPage, deletePage, duplicatePage, getPage, listPages, movePage, patchPage, setArchived, updatePage,
} from '../src/dev/wiki.js';
import { getWikiAccess, setWikiAccess } from '../src/dev/wiki-page-access.js';
import { searchWikiPages } from '../src/dev/wiki-search.js';
import { resolveWikiImage, storeWikiImage } from '../src/files/wiki-images.js';
import { testActorId } from './task-fixture.js';

const SLOW = { timeout: 60000 };
const MARK = `WIKILIST${Date.now()}`;
const users: number[] = [];
const teams: number[] = [];
let acc = 0;
let admin: Viewer;
let author: Viewer;
let reader: Viewer;
let editor: Viewer;
let teammate: Viewer;
let stranger: Viewer;
let team = 0;

async function person(login: string, kind: 'staff' | 'client' = 'staff'): Promise<Viewer> {
  const id = Number((await pool.query(
    `INSERT INTO users (account_id, login, name, role, kind) VALUES ($1, $2, $2, 'member', $3) RETURNING id`,
    [acc, `${MARK}-${login}`, kind]
  )).rows[0].id);
  users.push(id);
  return { userId: id, role: 'member', isStaff: kind === 'staff' };
}

async function page(title: string, by: Viewer, parentId: number | null = null, kind: 'page' | 'folder' = 'page'): Promise<number> {
  return Number((await createPage({ title: `${MARK} ${title}`, blocks: [], parentId, kind }, by)).id);
}

const ids = async (v: Viewer): Promise<number[]> => (await listPages(v)).map((p) => Number(p.id));

beforeAll(async () => {
  acc = await accountId();
  admin = { userId: await testActorId(), role: 'owner', isStaff: true };
  author = await person('author');
  reader = await person('reader');
  editor = await person('editor');
  teammate = await person('teammate');
  stranger = await person('stranger');
  team = Number((await pool.query('INSERT INTO teams (account_id, name) VALUES ($1, $2) RETURNING id', [acc, `${MARK} команда`])).rows[0].id);
  teams.push(team);
  await pool.query('INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)', [team, teammate.userId]);
}, 60000);

afterAll(async () => {
  await pool.query('DELETE FROM dev_wiki_pages WHERE account_id = $1 AND title LIKE $2', [acc, `${MARK}%`]);
  await pool.query('DELETE FROM teams WHERE id = ANY($1::bigint[])', [teams]);
  await pool.query('DELETE FROM users WHERE id = ANY($1::bigint[])', [users]);
  await pool.end();
}, 60000);

describe('папка, закрытая списком', () => {
  it('видна автору, допущенным людям, команде и администратору; остальным её нет нигде', SLOW, async () => {
    const folder = await page('Проект закрытый', author, null, 'folder');
    const inside = await page('Смета закрытая', author, folder);
    const deep = await page('Приложение глубже', author, inside);
    await setWikiAccess(folder, { mode: 'restricted', grants: [
      { userId: reader.userId, level: 'view' }, { teamId: team, level: 'view' },
    ] }, author);

    for (const who of [author, reader, teammate, admin]) {
      const seen = await ids(who);
      expect(seen).toEqual(expect.arrayContaining([folder, inside, deep]));
      expect(await getPage(deep, who)).not.toBeNull();
    }
    const hidden = await ids(stranger);
    expect(hidden).not.toContain(folder);
    expect(hidden).not.toContain(inside);
    expect(hidden).not.toContain(deep);
    expect(await getPage(inside, stranger)).toBeNull();
    expect((await searchWikiPages(`${MARK} Смета`, stranger)).map((h) => h.id)).not.toContain(inside);
    expect((await searchWikiPages(`${MARK} Смета`, reader)).map((h) => h.id)).toContain(inside);
    await expect(getWikiAccess(inside, stranger)).rejects.toMatchObject({ status: 404 });
    await expect(createPage({ title: `${MARK} внутрь`, blocks: [], parentId: folder }, stranger)).rejects.toMatchObject({ status: 400 });
  });

  it('«просмотр» не даёт править и добавлять страницы; «правка» — даёт, но доступ не раздаёт', SLOW, async () => {
    const folder = await page('Регламенты отдела', author, null, 'folder');
    const doc = await page('Регламент', author, folder);
    await setWikiAccess(folder, { mode: 'restricted', grants: [
      { userId: reader.userId, level: 'view' }, { userId: editor.userId, level: 'edit' },
    ] }, author);

    await expect(updatePage(doc, { title: `${MARK} взлом`, blocks: [] }, reader)).rejects.toMatchObject({ status: 403 });
    await expect(createPage({ title: `${MARK} от читателя`, blocks: [], parentId: folder }, reader)).rejects.toMatchObject({ status: 403 });
    expect((await getPage(doc, reader))!.canEdit).toBe(false);

    expect(await updatePage(doc, { title: `${MARK} Регламент v2`, blocks: [] }, editor)).toBe(true);
    const added = await page('От редактора', editor, folder);
    expect((await listPages(editor)).find((p) => Number(p.id) === doc)).toMatchObject({ canEdit: true });
    expect(await setArchived(added, true, editor)).toBeGreaterThan(0);

    await expect(setWikiAccess(folder, { mode: 'all', grants: [] }, editor)).rejects.toMatchObject({ status: 403 });
    await expect(setWikiAccess(doc, { mode: 'all', grants: [] }, reader)).rejects.toMatchObject({ status: 403 });
    expect((await getWikiAccess(folder, editor)).canManage).toBe(false);
    expect((await getWikiAccess(folder, author)).canManage).toBe(true);
    expect((await getWikiAccess(doc, reader)).inheritedFrom).toMatchObject({ id: folder });
  });

  it('список записывается целиком: повтор получателя схлопывается, отзыв закрывает сразу', SLOW, async () => {
    const doc = await page('Список целиком', author);
    const first = await setWikiAccess(doc, { mode: 'restricted', grants: [
      { userId: reader.userId, level: 'view' }, { userId: reader.userId, level: 'edit' }, { teamId: team, level: 'view' },
    ] }, author);
    expect(first.mode).toBe('restricted');
    expect(first.owner).toMatchObject({ id: author.userId });
    expect(first.grants).toHaveLength(2);
    expect(first.grants.find((g) => g.kind === 'user')).toMatchObject({ id: reader.userId, level: 'edit' });
    expect(await ids(teammate)).toContain(doc);

    await setWikiAccess(doc, { mode: 'restricted', grants: [] }, author);
    expect(await ids(reader)).not.toContain(doc);
    expect(await ids(teammate)).not.toContain(doc);
    expect(await ids(author)).toContain(doc);

    await setWikiAccess(doc, { mode: 'all', grants: [] }, admin);
    expect(await ids(stranger)).toContain(doc);
  });

  it('на открытой странице «правка» по списку даёт править названным, читают все', SLOW, async () => {
    const doc = await page('Открытая с редактором', author);
    await setWikiAccess(doc, { mode: 'all', grants: [{ userId: editor.userId, level: 'edit' }] }, author);
    expect(await ids(stranger)).toContain(doc);
    await expect(patchPage(doc, { title: `${MARK} чужая правка` }, stranger)).rejects.toMatchObject({ status: 403 });
    expect(await patchPage(doc, { title: `${MARK} Открытая с редактором v2` }, editor)).not.toBeNull();
  });

  it('получатель — только сотрудник и команда этого аккаунта', SLOW, async () => {
    const doc = await page('Проверка получателей', author);
    const client = await person('client', 'client');
    await expect(setWikiAccess(doc, { mode: 'restricted', grants: [{ userId: client.userId, level: 'view' }] }, author))
      .rejects.toMatchObject({ status: 400 });
    await expect(setWikiAccess(doc, { mode: 'restricted', grants: [{ teamId: 2_000_000_000, level: 'view' }] }, author))
      .rejects.toMatchObject({ status: 400 });
    expect((await getWikiAccess(doc, author)).mode).toBe('all');
  });

  it('вложенная закрытая страница не видна читателю папки; владелец папки видит всё в ней', SLOW, async () => {
    const folder = await page('Папка с тайником', author, null, 'folder');
    await setWikiAccess(folder, { mode: 'restricted', grants: [
      { userId: reader.userId, level: 'view' }, { userId: editor.userId, level: 'edit' },
    ] }, author);
    const nook = await page('Тайник редактора', editor, folder);
    await setWikiAccess(nook, { mode: 'restricted', grants: [] }, editor);
    expect(await ids(reader)).not.toContain(nook);
    expect(await ids(editor)).toContain(nook);
    expect(await ids(author)).toContain(nook);
    // Ветку с невидимой подстраницей читатель с правкой целиком не архивирует.
    await setWikiAccess(folder, { mode: 'restricted', grants: [{ userId: reader.userId, level: 'edit' }] }, author);
    await expect(setArchived(folder, true, reader)).rejects.toMatchObject({ status: 403 });
  });

  it('копия закрытой страницы закрыта и принадлежит копировавшему; «просмотр» копировать не даёт', SLOW, async () => {
    const doc = await page('Закрытый оригинал', author);
    await setWikiAccess(doc, { mode: 'restricted', grants: [
      { userId: reader.userId, level: 'view' }, { userId: editor.userId, level: 'edit' },
    ] }, author);
    // Читатель стал бы автором копии и получил бы на неё все права (ревью 22.11.2026).
    await expect(duplicatePage(doc, reader)).rejects.toMatchObject({ status: 403 });
    const copy = await duplicatePage(doc, editor);
    expect(copy).not.toBeNull();
    expect(await ids(stranger)).not.toContain(Number(copy!.id));
    expect(await ids(editor)).toContain(Number(copy!.id));
    expect((await getWikiAccess(Number(copy!.id), editor)).mode).toBe('restricted');

    const folder = await page('Чужая закрытая папка', author, null, 'folder');
    const inside = await page('Страница в чужой папке', author, folder);
    await setWikiAccess(folder, { mode: 'restricted', grants: [{ userId: reader.userId, level: 'view' }] }, author);
    await expect(duplicatePage(inside, reader)).rejects.toMatchObject({ status: 403 });
    const mine = await page('Страница читателя', reader);
    await expect(movePage(mine, { parentId: folder }, reader)).rejects.toMatchObject({ status: 403 });
  });

  it('редактор по списку не выносит чужую страницу из закрытой папки и не удаляет её', SLOW, async () => {
    const folder = await page('Папка под правкой', author, null, 'folder');
    const sub = await page('Подпапка внутри', author, folder, 'folder');
    const doc = await page('Чужая в закрытой', author, folder);
    await setWikiAccess(folder, { mode: 'restricted', grants: [{ userId: editor.userId, level: 'edit' }] }, author);

    await expect(movePage(doc, { parentId: null }, editor)).rejects.toMatchObject({ status: 403 });
    await expect(patchPage(doc, { parentId: null }, editor)).rejects.toMatchObject({ status: 403 });
    await expect(deletePage(doc, editor)).rejects.toMatchObject({ status: 403 });
    // Внутри закрытой ветки редактор переносит свободно; автор выносит сам.
    expect(await movePage(doc, { parentId: sub }, editor)).toBe(true);
    expect(await ids(stranger)).not.toContain(doc);
    expect(await movePage(doc, { parentId: null }, author)).toBe(true);
    expect(await ids(stranger)).toContain(doc);
  });

  it('#779: редактор по списку не может перенести чужую закрытую статью в другую закрытую папку и раскрыть её постороннему', SLOW, async () => {
    const f1 = await page('F1 закрытая A', author, null, 'folder');
    const subInF1 = await page('Открытая подпапка в F1', author, f1, 'folder');
    const doc = await page('Секретная статья P', author, f1);
    await setWikiAccess(f1, { mode: 'restricted', grants: [{ userId: editor.userId, level: 'edit' }] }, author);

    // Редактор B создаёт свою закрытую папку F2 и даёт доступ на просмотр сотруднику C (stranger).
    const f2 = await page('F2 закрытая B', editor, null, 'folder');
    await setWikiAccess(f2, { mode: 'restricted', grants: [{ userId: stranger.userId, level: 'view' }] }, editor);

    // Ни movePage, ни patchPage, ни updatePage не дают перенести P в корень или в F2.
    await expect(movePage(doc, { parentId: null }, editor)).rejects.toMatchObject({ status: 403 });
    await expect(movePage(doc, { parentId: f2 }, editor)).rejects.toMatchObject({ status: 403 });
    await expect(patchPage(doc, { parentId: f2 }, editor)).rejects.toMatchObject({ status: 403 });
    await expect(updatePage(doc, { title: `${MARK} Секретная статья P`, blocks: [], parentId: f2 }, editor))
      .rejects.toMatchObject({ status: 403 });
    expect(await getPage(doc, stranger)).toBeNull();

    // Внутри исходной закрытой ветки F1 редактор может переносить и переставлять.
    expect(await movePage(doc, { parentId: subInF1 }, editor)).toBe(true);
    expect(await movePage(doc, { parentId: f1 }, editor)).toBe(true);
    expect(await getPage(doc, stranger)).toBeNull();

    // Вложенная закрытая папка: выход из внутреннего списка во внешний F1 тоже запрещён редактору.
    const f1Inner = await page('F1 вложенная закрытая', author, f1, 'folder');
    await setWikiAccess(f1Inner, { mode: 'restricted', grants: [{ userId: editor.userId, level: 'edit' }] }, author);
    const innerDoc = await page('Вложенная секретная', author, f1Inner);
    await expect(movePage(innerDoc, { parentId: f1 }, editor)).rejects.toMatchObject({ status: 403 });

    // Редактор не может переместить чужую статью в новую закрытую подпапку с правкой для читателя C.
    await setWikiAccess(f1, { mode: 'restricted', grants: [
      { userId: editor.userId, level: 'edit' }, { userId: reader.userId, level: 'view' },
    ] }, author);
    const subB = await page('Закрытая подпапка редактора', editor, f1, 'folder');
    await setWikiAccess(subB, { mode: 'restricted', grants: [{ userId: reader.userId, level: 'edit' }] }, editor);
    await expect(movePage(doc, { parentId: subB }, editor)).rejects.toMatchObject({ status: 403 });
    await expect(patchPage(doc, { title: `${MARK} взлом читателем` }, reader)).rejects.toMatchObject({ status: 403 });

    // Редактор не может вытащить чужую статью наружу, спрятав её внутри созданной им открытой подпапки.
    const wrapper = await page('Открытая обёртка редактора', editor, f1, 'folder');
    expect(await movePage(doc, { parentId: wrapper }, editor)).toBe(true);
    await expect(movePage(wrapper, { parentId: null }, editor)).rejects.toMatchObject({ status: 403 });
    await expect(movePage(wrapper, { parentId: f2 }, editor)).rejects.toMatchObject({ status: 403 });
    expect(await getPage(doc, stranger)).toBeNull();

    // Собственно закрытая статья в корне: редактор не может переложить её в чужую папку.
    const standalone = await page('Собственно закрытая в корне', author);
    await setWikiAccess(standalone, { mode: 'restricted', grants: [{ userId: editor.userId, level: 'edit' }] }, author);
    const strangerFolder = await page('Открытая папка постороннего', stranger, null, 'folder');
    await expect(movePage(standalone, { parentId: strangerFolder }, editor)).rejects.toMatchObject({ status: 403 });

    // Автор статьи и администратор переносят без ограничений.
    expect(await movePage(doc, { parentId: f2 }, admin)).toBe(true);
    expect(await movePage(standalone, { parentId: strangerFolder }, author)).toBe(true);
  });

  it('удаление закрытой папки не открывает её содержимое: режим и список переходят на подстраницы', SLOW, async () => {
    const folder = await page('Удаляемая закрытая', author, null, 'folder');
    const kid = await page('Содержимое удаляемой', editor, folder);
    const own = await page('Со своим списком', author, folder);
    await setWikiAccess(folder, { mode: 'restricted', grants: [
      { userId: reader.userId, level: 'view' }, { userId: editor.userId, level: 'edit' },
    ] }, author);
    await setWikiAccess(own, { mode: 'restricted', grants: [] }, author);

    expect(await deletePage(folder, author)).toBe(true);
    expect(await ids(stranger)).not.toContain(kid);
    expect(await ids(reader)).toContain(kid);
    expect(await ids(author)).toContain(kid);
    const lifted = await getWikiAccess(kid, author);
    expect(lifted.mode).toBe('restricted');
    expect(lifted.grants.map((g) => `${g.id}:${g.level}`).sort()).toEqual(
      [`${author.userId}:edit`, `${editor.userId}:edit`, `${reader.userId}:view`].sort());
    // Подстраница со своим списком чужого списка не получила.
    expect(await ids(reader)).not.toContain(own);
    expect((await getWikiAccess(own, author)).grants).toHaveLength(0);
  });

  it('картинка закрытой списком статьи не допущенному не отдаётся', SLOW, async () => {
    const doc = await page('Скриншот по списку', author);
    const png = Buffer.concat([
      Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'),
      Buffer.from(`${MARK}-${Math.random()}`),
    ]);
    const img = await storeWikiImage(author, doc, png, 'схема.png');
    await setWikiAccess(doc, { mode: 'restricted', grants: [{ userId: reader.userId, level: 'view' }] }, author);
    expect(await resolveWikiImage(reader, img.key)).not.toBeNull();
    expect(await resolveWikiImage(stranger, img.key)).toBeNull();
  });

  it('«только администраторам» список не открывает', SLOW, async () => {
    const doc = await page('Админская со списком', admin);
    await setWikiAccess(doc, { mode: 'all', grants: [{ userId: reader.userId, level: 'edit' }] }, admin);
    await patchPage(doc, { adminOnly: true }, admin);
    expect(await ids(reader)).not.toContain(doc);
    expect(await getPage(doc, reader)).toBeNull();
  });
});
