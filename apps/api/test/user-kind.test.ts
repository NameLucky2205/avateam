import { afterAll, describe, expect, it } from 'vitest';

import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { createUser, updateUser } from '../src/users.js';
import { createSession, findSession } from '../src/auth/sessions.js';
import { addComment, getRecord, type Viewer } from '../src/records.js';
import { getChronicle } from '../src/chronicle.js';
import { searchRecords } from '../src/search.js';
import { createTestTask, testActorId } from './task-fixture.js';

/**
 * Тип учётной записи: сотрудник или клиент (миграция 0067).
 *
 * Главное здесь — не «поле сохраняется», а два свойства, ради которых тип и
 * заводился:
 *   1. заведённый обычным путём клиент НЕ видит внутренние комментарии сразу,
 *      без единой дополнительной настройки;
 *   2. клиенту нельзя выдать права сотрудника — ни при создании, ни правкой
 *      потом, ни в обход API.
 *
 * Клиент здесь создаётся тем же createUser, что и в админке, а viewer берётся
 * из НАСТОЯЩЕЙ сессии (createSession → findSession), а не собирается руками:
 * иначе тест проверял бы собственные допущения, а не рабочий путь.
 */
const MARK = `KIND-${Date.now()}`;
const HIDDEN_TEXT = `${MARK} внутреннее обсуждение`;
const PUBLIC_TEXT = `${MARK} публичный ответ`;

const created: number[] = [];

async function newClient(suffix: string) {
  const u = await createUser({
    login: `${MARK}-${suffix}`,
    password: 'client-password',
    name: 'Клиент',
    surname: 'Внешний',
    kind: 'client',
    createMailbox: false,
  });
  created.push(u.id);
  return u;
}

describe('тип учётной записи: клиент', () => {
  it('createUser с kind=client даёт клиента, и is_staff выводится сам', async () => {
    const u = await newClient('a');
    expect(u.kind).toBe('client');
    expect(u.isStaff).toBe(false);
    // Роль по умолчанию — самая ограниченная из существующих.
    expect(u.role).toBe('member');
  });

  it('по умолчанию (без kind) создаётся сотрудник', async () => {
    const u = await createUser({
      login: `${MARK}-staff`, password: 'staff-password', name: 'Сотрудник', createMailbox: false,
    });
    created.push(u.id);
    expect(u.kind).toBe('staff');
    expect(u.isStaff).toBe(true);
  });

  it('клиенту нельзя выдать роль администратора при создании', async () => {
    await expect(createUser({
      login: `${MARK}-bad`, password: 'client-password', name: 'Клиент',
      kind: 'client', role: 'admin', createMailbox: false,
    })).rejects.toThrow(/владельцем или администратором/i);
  });

  it('клиенту нельзя выдать роль администратора правкой', async () => {
    const u = await newClient('b');
    await expect(updateUser(u.id, { role: 'admin' }, 'owner')).rejects.toThrow(/владельцем или администратором/i);
  });

  it('администратора нельзя превратить в клиента, не понизив роль', async () => {
    // Обратная последовательность того же запрета: иначе права сотрудника
    // сохранились бы за учёткой, помеченной как клиентская.
    const admin = await createUser({
      login: `${MARK}-adm`, password: 'admin-password', name: 'Админ', role: 'admin', createMailbox: false,
    });
    created.push(admin.id);
    await expect(updateUser(admin.id, { kind: 'client' }, 'owner')).rejects.toThrow(/владельцем или администратором/i);

    // А вместе с понижением роли — можно.
    const converted = await updateUser(admin.id, { kind: 'client', role: 'member' }, 'owner');
    expect(converted.kind).toBe('client');
    expect(converted.isStaff).toBe(false);
  });

  it('is_staff нельзя задать напрямую — только через kind', async () => {
    const u = await newClient('c');
    // Колонка GENERATED: попытка записи отвергается самой базой, а не проверкой
    // в коде, поэтому обойти её через прямой UPDATE тоже нельзя.
    await expect(
      pool.query('UPDATE users SET is_staff = TRUE WHERE id = $1', [u.id])
    ).rejects.toThrow();

    await updateUser(u.id, { kind: 'staff' }, 'owner');
    const back = (await pool.query('SELECT kind, is_staff AS "isStaff" FROM users WHERE id=$1', [u.id])).rows[0];
    expect(back).toEqual({ kind: 'staff', isStaff: true });
  });
});

describe('клиент не видит внутренние комментарии из коробки', () => {
  // Хроника и поиск ниже идут по всему аккаунту копии боевой БД — под
  // параллельной нагрузкой сьютов 5 с дефолтного таймаута не хватает.
  it('сессия клиента приходит с isStaff=false, и лента к нему приходит без внутреннего', { timeout: 60000 }, async () => {
    const acc = await accountId();
    const actorId = await testActorId();
    const client = await newClient('feed');

    const task = (await createTestTask(`${MARK}-заявка`)) as { id: number };
    // Клиент — участник записи, иначе он не увидит её вовсе и тест проверял бы
    // видимость записи, а не фильтрацию комментариев.
    await pool.query(
      `INSERT INTO record_assignees (record_id, user_id, role) VALUES ($1,$2,'participant')
       ON CONFLICT DO NOTHING`,
      [task.id, client.id]
    );
    await addComment(task.id, PUBLIC_TEXT, actorId);
    await addComment(task.id, HIDDEN_TEXT, actorId, { isHidden: true });

    // Настоящий вход: токен → сессия → viewer. Ничего не подставляем руками.
    const token = await createSession(acc, client.id, 'test');
    const session = await findSession(token);
    expect(session?.isStaff).toBe(false);

    const viewer: Viewer = {
      userId: session!.userId, role: session!.role, isStaff: session!.isStaff,
    };

    const rec = (await getRecord(task.id, viewer)) as { actions: { text: string | null }[] };
    const texts = rec.actions.map((a) => a.text ?? '');
    expect(texts).toContain(PUBLIC_TEXT);
    expect(texts).not.toContain(HIDDEN_TEXT);

    // И остальные каналы, закрытые ранее, — тем же viewer'ом из сессии.
    const chronicle = await getChronicle(viewer, { limit: 200 });
    expect(chronicle.items.map((i) => i.text ?? '')).not.toContain(HIDDEN_TEXT);

    const { data: hits } = await searchRecords('внутреннее обсуждение', viewer);
    expect(hits.some((h) => h.id === task.id)).toBe(false);
  });
});

afterAll(async () => {
  try {
    await pool.query('DELETE FROM record_assignees WHERE user_id = ANY($1)', [created]);
    await pool.query(`DELETE FROM records WHERE title LIKE '%' || $1 || '%'`, [MARK]);
    await pool.query('DELETE FROM sessions WHERE user_id = ANY($1)', [created]);
    await pool.query('DELETE FROM email_mailboxes WHERE user_id = ANY($1)', [created]);
    await pool.query('DELETE FROM users WHERE id = ANY($1)', [created]);
  } catch {
    /* ignore cleanup failure */
  }
  await pool.end();
});
