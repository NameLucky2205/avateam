// GitLab #134 (P0): вики Разработки была без прав. Участник видел в дереве
// «Доступы» и «Key store» и мог править, переносить, архивировать и удалять
// любые страницы. Проверяем на живой базе: закрытые ветки (admin_only, 0213)
// не видны участнику ни в дереве, ни по ссылке, ни в поиске, ни в файлах;
// править — автор и администратор; пометку ставит администратор.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import type { Viewer } from '../src/records.js';
import {
  createFromTemplate, createPage, deletePage, duplicatePage, getPage, listPages, listTemplates, movePage, patchPage, setArchived, setFavorite, updatePage,
} from '../src/dev/wiki.js';
import { searchWikiPages } from '../src/dev/wiki-search.js';
import { resolveWikiImage, storeWikiImage } from '../src/files/wiki-images.js';
import { resolveWikiAttachment, storeWikiAttachment } from '../src/files/wiki-attachments.js';
import { testActorId } from './task-fixture.js';

const SLOW = { timeout: 60000 };
const MARK = `WIKIACL${Date.now()}`;
const users: number[] = [];
let acc = 0;
let admin: Viewer;
let member: Viewer;
let other: Viewer;
let client: Viewer;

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
  member = await person('member');
  other = await person('other');
  client = await person('client', 'client');
}, 60000);

afterAll(async () => {
  await pool.query('DELETE FROM dev_wiki_pages WHERE account_id = $1 AND title LIKE $2', [acc, `${MARK}%`]);
  await pool.query('DELETE FROM users WHERE id = ANY($1::bigint[])', [users]);
  await pool.end();
}, 60000);

describe('закрытая ветка («только администраторам»)', () => {
  it('не видна участнику: дерево, ссылка, поиск, избранное; администратору — видна с пометкой', SLOW, async () => {
    const folder = await page('Секреты', admin, null, 'folder');
    const secret = await page('Ключи секретные', admin, folder);
    const open = await page('Регламент открытый', admin);
    await patchPage(folder, { adminOnly: true }, admin);

    const seen = await ids(member);
    expect(seen).toContain(open);
    expect(seen).not.toContain(folder);
    expect(seen).not.toContain(secret);
    expect(await getPage(secret, member)).toBeNull();
    expect((await searchWikiPages(`${MARK} Ключи`, member)).map((h) => h.id)).not.toContain(secret);
    await expect(setFavorite(secret, member, true)).rejects.toMatchObject({ status: 404 });

    const adminTree = await listPages(admin);
    expect(adminTree.find((p) => Number(p.id) === folder)).toMatchObject({ adminOnly: true, restricted: true });
    expect(adminTree.find((p) => Number(p.id) === secret)).toMatchObject({ adminOnly: false, restricted: true });
    expect((await searchWikiPages(`${MARK} Ключи`, admin)).map((h) => h.id)).toContain(secret);
  });

  it('участник не правит, не переносит, не архивирует и не удаляет закрытое — 404; не вкладывает в него своё', SLOW, async () => {
    const secret = await page('Закрытая', admin);
    await patchPage(secret, { adminOnly: true }, admin);
    const mine = await page('Моя', member);

    await expect(patchPage(secret, { title: 'взлом' }, member)).rejects.toMatchObject({ status: 404 });
    await expect(updatePage(secret, { title: 'взлом', blocks: [] }, member)).rejects.toMatchObject({ status: 404 });
    await expect(movePage(secret, { parentId: null }, member)).rejects.toMatchObject({ status: 404 });
    await expect(setArchived(secret, true, member)).rejects.toMatchObject({ status: 404 });
    await expect(deletePage(secret, member)).rejects.toMatchObject({ status: 404 });
    await expect(movePage(mine, { parentId: secret }, member)).rejects.toMatchObject({ status: 400 });
    await expect(createPage({ title: `${MARK} внутрь`, blocks: [], parentId: secret }, member)).rejects.toMatchObject({ status: 400 });
    expect((await pool.query('SELECT title, archived_at FROM dev_wiki_pages WHERE id = $1', [secret])).rows[0])
      .toMatchObject({ title: `${MARK} Закрытая`, archived_at: null });
  });

  it('удаление закрытой папки не открывает её содержимое: пометка переходит на детей', SLOW, async () => {
    const folder = await page('Удаляемые секреты', admin, null, 'folder');
    const kid = await page('Секрет внутри', admin, folder);
    await patchPage(folder, { adminOnly: true }, admin);
    expect(await deletePage(folder, admin)).toBe(true);
    expect(await ids(member)).not.toContain(kid);
    expect((await pool.query('SELECT admin_only FROM dev_wiki_pages WHERE id = $1', [kid])).rows[0].admin_only).toBe(true);
  });

  it('свою ветку с закрытой подстраницей участник не архивирует', SLOW, async () => {
    const mine = await page('Моя с закрытым внутри', member);
    const inner = await page('Моя же подстраница', member, mine);
    await patchPage(inner, { adminOnly: true }, admin);
    await expect(setArchived(mine, true, member)).rejects.toMatchObject({ status: 403 });
  });

  it('пометку ставит и снимает только администратор', SLOW, async () => {
    const mine = await page('Своя — закрыть нельзя', member);
    await expect(patchPage(mine, { adminOnly: true }, member)).rejects.toMatchObject({ status: 403 });
    expect((await pool.query('SELECT admin_only FROM dev_wiki_pages WHERE id = $1', [mine])).rows[0].admin_only).toBe(false);
  });

  it('копия закрытой остаётся закрытой; участник не копирует закрытые подстраницы', SLOW, async () => {
    const secret = await page('Копия секрета', admin);
    await patchPage(secret, { adminOnly: true }, admin);
    const copy = await duplicatePage(secret, admin);
    expect(copy).toMatchObject({ adminOnly: true, restricted: true });

    const openParent = await page('Открытый раздел', member);
    const hidden = await page('Скрытая подстраница', admin, openParent);
    await patchPage(hidden, { adminOnly: true }, admin);
    const memberCopy = await duplicatePage(openParent, member);
    const copiedKids = (await pool.query('SELECT title FROM dev_wiki_pages WHERE parent_id = $1', [memberCopy!.id])).rows;
    expect(copiedKids).toHaveLength(0);
  });

  it('картинка закрытой статьи по ключу участнику не отдаётся; прикладывать — только автору и администратору', SLOW, async () => {
    const secret = await page('Скриншот секрета', admin);
    await patchPage(secret, { adminOnly: true }, admin);
    // Однопиксельный PNG с уникальным хвостом: ключ — sha256, и он не должен
    // совпасть с картинкой открытой статьи.
    const png = Buffer.concat([
      Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'),
      Buffer.from(`${MARK}-${Math.random()}`),
    ]);
    const img = await storeWikiImage(admin, secret, png, 'секрет.png');
    expect(await resolveWikiImage(admin, img.key)).not.toBeNull();
    expect(await resolveWikiImage(member, img.key)).toBeNull();

    await expect(storeWikiImage(member, secret, png, 'x.png')).rejects.toMatchObject({ status: 404 });
    const alien = await page('Чужая для картинки', other);
    await expect(storeWikiImage(member, alien, png, 'x.png')).rejects.toMatchObject({ status: 403 });
  });

  it('#762: статья из шаблона в закрытой «только администраторам» папке сохраняет ограничение вместе с подстраницей и файлами', SLOW, async () => {
    const closedFolder = await page('Закрытая папка шаблона', admin, null, 'folder');
    await patchPage(closedFolder, { adminOnly: true }, admin);
    const nestedFolder = await page('Вложенная папка без своей метки', admin, closedFolder, 'folder');
    // Сам шаблон не помечен admin_only — ограничение унаследовано от closedFolder.
    const tpl = Number((await createPage({
      title: `${MARK} Закрытый шаблон`,
      parentId: nestedFolder,
      isTemplate: true,
      blocks: [{ type: 'text', html: `<p>Секретный текст ${MARK}762</p>` }],
    }, admin)).id);
    const sub = Number((await createPage({
      title: `${MARK} Подстраница закрытого шаблона`,
      parentId: tpl,
      blocks: [{ type: 'text', html: `<p>Подстраница секрета ${MARK}762</p>` }],
    }, admin)).id);
    const png = Buffer.concat([
      Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'),
      Buffer.from(`${MARK}-762-${Math.random()}`),
    ]);
    const img = await storeWikiImage(admin, tpl, png, 'diagram.png');
    const att = await storeWikiAttachment(admin, tpl, Buffer.from(`Секретное вложение ${MARK}762`), 'spec.txt');

    // Исходный шаблон и его подстраница невидимы обычному сотруднику, а у администратора шаблон помечен restricted=true.
    expect(await getPage(tpl, member)).toBeNull();
    expect(await getPage(sub, member)).toBeNull();
    expect((await listTemplates(member)).map((t) => t.id)).not.toContain(tpl);
    expect((await listTemplates(admin)).find((t) => t.id === tpl)).toMatchObject({ restricted: true });

    // Администратор создаёт статью из шаблона в корне общей вики.
    const created = await createFromTemplate(
      { templateId: tpl, title: `${MARK} Копия из закрытого шаблона`, parentId: null },
      admin,
    );
    const copyId = Number(created.id);
    expect(created).toMatchObject({ adminOnly: true, restricted: true, parentId: null });

    const adminTree = await listPages(admin);
    const copiedSub = adminTree.find((p) => Number(p.parentId) === copyId);
    expect(copiedSub).toBeDefined();
    expect(copiedSub?.restricted).toBe(true);

    // Обычный сотрудник не видит ни корень копии, ни подстраницу, ни поиск, ни картинку, ни вложение.
    const memberIds = await ids(member);
    expect(memberIds).not.toContain(copyId);
    expect(memberIds).not.toContain(Number(copiedSub!.id));
    expect(await getPage(copyId, member)).toBeNull();
    expect(await getPage(Number(copiedSub!.id), member)).toBeNull();
    expect((await searchWikiPages(`${MARK}762`, member)).map((h) => h.id)).not.toContain(copyId);
    expect(await resolveWikiImage(member, img.key)).toBeNull();
    expect(await resolveWikiAttachment(member, att.key)).toBeNull();

    // Администратор видит и копию, и её файлы.
    expect(await getPage(copyId, admin)).toMatchObject({ adminOnly: true, restricted: true });
    expect(await resolveWikiImage(admin, img.key)).not.toBeNull();
    expect(await resolveWikiAttachment(admin, att.key)).not.toBeNull();
  });
});

describe('правка, перенос, архив и удаление открытых страниц', () => {
  it('чужую участник только читает: 403 на правку, перенос, архив, удаление', SLOW, async () => {
    const alien = await page('Чужая', other);
    expect((await getPage(alien, member))?.canEdit).toBe(false);
    await expect(patchPage(alien, { title: 'моя теперь' }, member)).rejects.toMatchObject({ status: 403 });
    await expect(movePage(alien, { parentId: null }, member)).rejects.toMatchObject({ status: 403 });
    await expect(setArchived(alien, true, member)).rejects.toMatchObject({ status: 403 });
    await expect(deletePage(alien, member)).rejects.toMatchObject({ status: 403 });
  });

  it('автор правит, переносит и удаляет свою; администратор — любую', SLOW, async () => {
    const mine = await page('Своя', member);
    expect((await getPage(mine, member))?.canEdit).toBe(true);
    await expect(patchPage(mine, { title: `${MARK} Своя (2)` }, member)).resolves.toBeTruthy();
    expect(await movePage(mine, { parentId: null }, member)).toBe(true);
    expect(await deletePage(mine, member)).toBe(true);

    const alien = await page('Чужая для администратора', other);
    await expect(patchPage(alien, { title: `${MARK} поправил админ` }, admin)).resolves.toBeTruthy();
  });

  it('свою ветку с чужой подстраницей участник целиком не архивирует', SLOW, async () => {
    const mine = await page('Моя ветка', member);
    await page('Чужая внутри моей', other, mine);
    await expect(setArchived(mine, true, member)).rejects.toMatchObject({ status: 403 });
    const solo = await page('Моя ветка без чужих', member);
    await page('Моя подстраница', member, solo);
    expect(await setArchived(solo, true, member)).toBe(2);
  });

  it('создавать страницы в открытой ветке может любой сотрудник', SLOW, async () => {
    const folder = await page('Общая папка', admin, null, 'folder');
    await expect(page('Моя в общей', member, folder)).resolves.toBeGreaterThan(0);
  });

  it('клиентской учётке вики не отдаётся: 403', SLOW, async () => {
    await expect(listPages(client)).rejects.toMatchObject({ status: 403 });
    await expect(createPage({ title: `${MARK} клиент`, blocks: [] }, client)).rejects.toMatchObject({ status: 403 });
  });
});

// Ретест QA 22.10.2026: закрывали страницы по названию, и пароль на странице с
// нейтральным названием оставался виден всем сотрудникам. Теперь сервер не даёт
// сотруднику положить в вики пароль или ключ, а администратору — даёт, но такая
// страница сразу закрывается «только администраторам» (0254). Значения —
// синтетические.
describe('пароли и ключи в тексте страницы', () => {
  const html = (text: string) => [{ type: 'text' as const, html: text }];
  const SECRET = '<p>Логин: qa-admin</p><p>Пароль: Qw3rty-2026</p>';
  const DENIED = { status: 400, message: expect.stringMatching(/пароль или ключ/) };

  it('участник не создаёт страницу с паролем: 400, страницы нет', SLOW, async () => {
    const title = `${MARK} Стенд с паролем`;
    await expect(createPage({ title, blocks: html(SECRET) }, member)).rejects.toMatchObject(DENIED);
    expect((await pool.query('SELECT 1 FROM dev_wiki_pages WHERE title = $1', [title])).rowCount).toBe(0);
  });

  it('участник не вписывает пароль в свою страницу — ни правкой текста, ни заменой целиком', SLOW, async () => {
    const mine = await page('Мой стенд', member);
    await expect(patchPage(mine, { html: SECRET }, member)).rejects.toMatchObject(DENIED);
    await expect(updatePage(mine, { title: `${MARK} Мой стенд`, blocks: html(SECRET) }, member))
      .rejects.toMatchObject(DENIED);
    const after = await getPage(mine, member);
    expect(after).not.toBeNull();
    expect(JSON.stringify(after!.blocks)).not.toContain('Qw3rty');
  });

  it('участник не пишет пароль в название страницы — его видно в дереве и поиске', SLOW, async () => {
    await expect(createPage({ title: `${MARK} Пароль: Qwerty123`, blocks: [] }, member)).rejects.toMatchObject(DENIED);
    const mine = await page('Мой стенд для названия', member);
    await expect(patchPage(mine, { title: `${MARK} пароль admin123` }, member)).rejects.toMatchObject(DENIED);
  });

  it('файл ключей (.env, .pem): участнику — 400, у администратора статья закрывается', SLOW, async () => {
    const env = Buffer.from(`DB_PASSWORD=${MARK}`);
    const mine = await page('Моя статья с файлом', member);
    await expect(storeWikiAttachment(member, mine, env, 'prod.env'))
      .rejects.toMatchObject({ status: 400, message: expect.stringMatching(/файл с ключами/) });
    await expect(storeWikiAttachment(member, mine, Buffer.from(`ТЗ ${MARK}`), 'ТЗ.txt')).resolves.toBeTruthy();
    expect((await getPage(mine, member))?.restricted).toBe(false);

    const adminPage = await page('Статья администратора с ключом', admin);
    await storeWikiAttachment(admin, adminPage, Buffer.from(`-----BEGIN ${MARK}-----`), 'server.pem');
    expect(await getPage(adminPage, admin)).toMatchObject({ adminOnly: true, restricted: true });
    expect(await getPage(adminPage, member)).toBeNull();
  });

  it('регламент со словом «пароль» участник сохраняет как обычно', SLOW, async () => {
    const mine = await page('Как сменить пароль', member);
    await expect(patchPage(mine, { html: '<p>Как сменить пароль: откройте «Мои настройки».</p>' }, member))
      .resolves.toBeTruthy();
    expect((await getPage(mine, member))?.restricted).toBe(false);
  });

  it('администратор сохраняет пароль — страница сразу закрывается от сотрудников', SLOW, async () => {
    const open = await page('Стенд администратора', admin);
    await expect(patchPage(open, { html: SECRET }, admin)).resolves.toBeTruthy();
    expect(await getPage(open, admin)).toMatchObject({ adminOnly: true, restricted: true });
    expect(await getPage(open, member)).toBeNull();
    expect((await searchWikiPages('Qw3rty', member)).map((h) => h.id)).not.toContain(open);
  });
});
