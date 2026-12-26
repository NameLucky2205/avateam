import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { pool } from '../src/db.js';
import {
  appendAssistantMessage, appendUserMessage, createChat, deleteChat,
  getChat, listChats, recentMessages, renameChat,
} from '../src/ai/chats.js';


/**
 * Разговоры с ассистентом: своё видно, чужое — нет.
 *
 * Переписка — рабочий материал: в ней найденные задачи, собранные списки,
 * согласованные формулировки. И она же — самое личное, что есть в системе
 * после почты: чужие вопросы показывают, чем человек занят и чего не знает.
 * Поэтому проверяем не только «сохранилось и прочиталось», но и то, что сосед
 * по аккаунту не дотянется до разговора ни чтением, ни удалением.
 */

const SLOW = { timeout: 60000 };
const MARK = `CHAT-${Date.now()}`;

let me = 0;
let other = 0;

/*
 * Свои пользователи, а не общий тестовый актёр: файлы тестов идут параллельно, и
 * сосед, подчищающий «свои» разговоры по user_id, унёс бы чужие вместе с ними.
 */
beforeAll(async () => {
  const acc = (await pool.query('SELECT id FROM accounts ORDER BY id LIMIT 1')).rows[0].id;
  const makeUser = async (suffix: string, name: string): Promise<number> => Number((await pool.query(
    `INSERT INTO users (account_id, login, name, surname, role, kind, status, password_hash)
     VALUES ($1, $2, $3, 'Тестовый', 'member', 'staff', 'active', 'x') RETURNING id`,
    [acc, `${MARK}-${suffix}`.toLowerCase(), name]
  )).rows[0].id);
  me = await makeUser('me', 'Хозяин разговоров');
  other = await makeUser('other', 'Сосед');
});

afterAll(async () => {
  await pool.query('DELETE FROM ai_chats WHERE user_id = $1 OR user_id = $2', [me, other]);
  await pool.query('DELETE FROM users WHERE id = $1 OR id = $2', [me, other]);
});

describe('разговор сохраняется', () => {
  it('заголовок берётся из первого вопроса', SLOW, async () => {
    const chat = await createChat(me, 'Сколько задач в проекте platform?');

    expect(chat.title).toContain('Сколько задач');
    expect(chat.id).toBeGreaterThan(0);
  });

  it('в истории различает разговор с ответом и старую неудачную попытку', SLOW, async () => {
    const failed = await createChat(me, `${MARK} без ответа`);
    await appendUserMessage(failed.id, me, 'Вопрос');
    const answered = await createChat(me, `${MARK} с ответом`);
    await appendUserMessage(answered.id, me, 'Вопрос');
    await appendAssistantMessage(answered.id, me, 'Ответ');

    const list = await listChats(me);
    expect(list.find((c) => c.id === failed.id)?.hasReply).toBe(false);
    expect(list.find((c) => c.id === answered.id)?.hasReply).toBe(true);
  });

  /*
   * Заголовок длиной в абзац превращает список разговоров в простыню, а
   * различать их надо с одного взгляда.
   */
  it('длинный вопрос в заголовке подрезается', SLOW, async () => {
    const chat = await createChat(me, 'а'.repeat(300));

    expect(chat.title.length).toBeLessThanOrEqual(80);
  });

  it('помнит вопросы и ответы по порядку', SLOW, async () => {
    const chat = await createChat(me, 'Первый вопрос');
    await appendUserMessage(chat.id, me, 'Первый вопрос');
    await appendAssistantMessage(chat.id, me, 'Первый ответ');
    await appendUserMessage(chat.id, me, 'Второй вопрос');

    const full = await getChat(chat.id, me);

    expect(full?.messages.map((m) => m.content)).toEqual(['Первый вопрос', 'Первый ответ', 'Второй вопрос']);
    expect(full?.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
  });

  /*
   * Предложенное действие — часть ответа: вернувшись к разговору, человек
   * должен видеть, что ассистент собирался сделать, а не голое «проверьте и
   * подтвердите».
   */
  it('хранит предложенные действия вместе с ответом', SLOW, async () => {
    const chat = await createChat(me, 'Создай задачу');
    await appendAssistantMessage(chat.id, me, 'Проверьте и подтвердите:', [
      { tool: 'create_record', title: 'Создать запись «Проверить»', args: { objectTypeKey: 'task' } },
    ]);

    const full = await getChat(chat.id, me);

    expect(full?.messages[0]?.actions?.[0]?.tool).toBe('create_record');
  });

  it('в списке разговоров свежий — первый', SLOW, async () => {
    const older = await createChat(me, `${MARK} старый`);
    await appendUserMessage(older.id, me, 'что-то');
    const newer = await createChat(me, `${MARK} новый`);

    const list = await listChats(me);

    expect(list[0]?.id).toBe(newer.id);
  });

  it('переименование меняет заголовок', SLOW, async () => {
    const chat = await createChat(me, 'Было');

    await renameChat(chat.id, me, 'Стало');

    expect((await getChat(chat.id, me))?.title).toBe('Стало');
  });

  it('удаление уносит и сообщения', SLOW, async () => {
    const chat = await createChat(me, 'На удаление');
    await appendUserMessage(chat.id, me, 'вопрос');

    await deleteChat(chat.id, me);

    expect(await getChat(chat.id, me)).toBeNull();
    const left = await pool.query('SELECT id FROM ai_chat_messages WHERE chat_id = $1', [chat.id]);
    expect(left.rowCount).toBe(0);
  });
});

describe('чужой разговор недоступен', () => {
  it('сосед по аккаунту не прочитает', SLOW, async () => {
    const chat = await createChat(me, 'Мой разговор');
    await appendUserMessage(chat.id, me, 'секрет');

    expect(await getChat(chat.id, other)).toBeNull();
  });

  it('сосед не видит его в своём списке', SLOW, async () => {
    const chat = await createChat(me, `${MARK} только мой`);

    const theirs = await listChats(other);

    expect(theirs.map((c) => c.id)).not.toContain(chat.id);
  });

  it('сосед не удалит и не переименует', SLOW, async () => {
    const chat = await createChat(me, 'Мой разговор');

    await expect(deleteChat(chat.id, other)).rejects.toThrow();
    await expect(renameChat(chat.id, other, 'Взломано')).rejects.toThrow();
    expect((await getChat(chat.id, me))?.title).toBe('Мой разговор');
  });

  it('сосед не допишет в него сообщение', SLOW, async () => {
    const chat = await createChat(me, 'Мой разговор');

    await expect(appendUserMessage(chat.id, other, 'подложное')).rejects.toThrow();
  });
});

describe('память разговора для модели', () => {
  /*
   * Ассистент должен помнить, о чём речь: «а кто исполнитель?» после «найди
   * задачу 60225» — это вопрос про ту же задачу. Но тащить в каждый запрос всю
   * переписку нельзя: она растёт, а окно модели — нет.
   */
  it('отдаёт последние сообщения, не всю переписку', SLOW, async () => {
    const chat = await createChat(me, 'Длинный разговор');
    for (let i = 1; i <= 30; i++) await appendUserMessage(chat.id, me, `вопрос ${i}`);

    const recent = await recentMessages(chat.id, me, 10);

    expect(recent).toHaveLength(10);
    expect(recent.at(-1)?.content).toBe('вопрос 30');
    expect(recent[0]?.content).toBe('вопрос 21');
  });

  it('у чужого разговора памяти не даёт', SLOW, async () => {
    const chat = await createChat(me, 'Мой разговор');
    await appendUserMessage(chat.id, me, 'секрет');

    expect(await recentMessages(chat.id, other, 10)).toEqual([]);
  });
});
