import { afterAll, afterEach, beforeAll, beforeEach, describe, it, expect, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import { aiRouter } from '../src/ai/agents.js';
import { pool } from '../src/db.js';


/**
 * Переписка с ассистентом переживает закрытие окна и помнит, о чём речь.
 *
 * Панель держала историю в памяти вкладки: закрыл — забыл, на другом устройстве
 * её нет, а «а кто исполнитель?» после «найди задачу 60225» ассистент понимал
 * как вопрос ни о чём. Разговор теперь заводится с первого вопроса, и ответ
 * несёт его id — дальше беседа идёт в нём.
 */

const SLOW = { timeout: 60000 };

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  req.auth = { userId: actorId, accountId: 1, role: 'owner', login: 'tester', isStaff: true } as never;
  next();
});
app.use('/api', aiRouter);
app.use((err: { status?: number; message?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  res.status(err?.status ?? 500).json({ error: err?.message ?? 'Внутренняя ошибка' });
});

let server: Server;
let base = '';
let actorId = 1;
let sentBodies: Array<Record<string, unknown>> = [];
const saved: Record<string, string | undefined> = {};
const ENV_KEYS = ['AI_PROVIDER', 'AI_API_KEY', 'AI_BASE_URL', 'AI_MODEL'] as const;

function gatewaySays(...contents: string[]): void {
  const realFetch = globalThis.fetch;
  let step = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL, init?: RequestInit) => {
    if (!String(url).includes('gateway.test')) return realFetch(url, init);
    sentBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    const content = contents[Math.min(step, contents.length - 1)] ?? '';
    step += 1;
    return new Response(
      JSON.stringify({ choices: [{ message: { content } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }));
}

interface ChatAnswer { text?: string; chatId?: number; actions?: unknown[] }

async function ask(prompt: string, chatId?: number): Promise<ChatAnswer> {
  const res = await fetch(`${base}/api/ai/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(chatId ? { prompt, chatId } : { prompt }),
  });
  return (await res.json()) as ChatAnswer;
}

// Свой пользователь: тестовые файлы идут параллельно, и общий актёр означал бы,
// что уборка одного файла уносит разговоры другого.
beforeAll(async () => {
  const acc = (await pool.query('SELECT id FROM accounts ORDER BY id LIMIT 1')).rows[0].id;
  actorId = Number((await pool.query(
    `INSERT INTO users (account_id, login, name, surname, role, kind, status, password_hash)
     VALUES ($1, $2, 'Собеседник', 'Тестовый', 'owner', 'staff', 'active', 'x') RETURNING id`,
    [acc, `chat-routes-${Date.now()}`]
  )).rows[0].id);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      const addr = server.address();
      base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
      resolve();
    });
  });
});

afterAll(async () => {
  await pool.query('DELETE FROM ai_chats WHERE user_id = $1', [actorId]);
  await pool.query('DELETE FROM users WHERE id = $1', [actorId]);
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  process.env.AI_PROVIDER = 'openai-compatible';
  process.env.AI_API_KEY = 'test-key';
  process.env.AI_BASE_URL = 'http://gateway.test/llm/v1';
  process.env.AI_MODEL = 'main';
  sentBodies = [];
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  }
  vi.unstubAllGlobals();
});

describe('разговор заводится сам', () => {
  it('сбой шлюза не создаёт пустой разговор и не дописывает вопрос в существующий', SLOW, async () => {
    gatewaySays('Первый ответ.');
    const existing = await ask('Первый вопрос');
    const before = await fetch(`${base}/api/ai/chats`).then((r) => r.json()) as Array<{ id: number }>;

    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL, init?: RequestInit) => {
      if (String(url).includes('gateway.test')) {
        return new Response(JSON.stringify({ error: 'too many tokens' }), { status: 400 });
      }
      return realFetch(url, init);
    }));

    const failedNew = await fetch(`${base}/api/ai/chat`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: 'Неудачный новый вопрос' }),
    });
    const failedExisting = await fetch(`${base}/api/ai/chat`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: 'Неудачное продолжение', chatId: existing.chatId }),
    });
    const after = await fetch(`${base}/api/ai/chats`).then((r) => r.json()) as Array<{ id: number }>;
    const history = await fetch(`${base}/api/ai/chats/${existing.chatId}`).then((r) => r.json()) as {
      messages: unknown[];
    };

    expect(failedNew.status).toBe(503);
    expect(failedExisting.status).toBe(503);
    expect(after.map((c) => c.id)).toEqual(before.map((c) => c.id));
    expect(history.messages).toHaveLength(2);
  });

  it('первый вопрос создаёт разговор и возвращает его id', SLOW, async () => {
    gatewaySays('В проекте 42 задачи.');

    const answer = await ask('Сколько задач в проекте platform?');

    expect(answer.chatId).toBeGreaterThan(0);
    expect(answer.text).toContain('42');

    const list = await fetch(`${base}/api/ai/chats`).then((r) => r.json()) as Array<{ id: number; title: string }>;
    expect(list.some((c) => c.id === answer.chatId)).toBe(true);
    expect(list.find((c) => c.id === answer.chatId)?.title).toContain('Сколько задач');
  });

  it('переписка сохраняется целиком — вопрос и ответ', SLOW, async () => {
    gatewaySays('Ответ ассистента.');

    const { chatId } = await ask('Вопрос человека');

    const chat = await fetch(`${base}/api/ai/chats/${chatId}`).then((r) => r.json()) as {
      messages: Array<{ role: string; content: string }>;
    };
    expect(chat.messages).toHaveLength(2);
    expect(chat.messages[0]).toMatchObject({ role: 'user', content: 'Вопрос человека' });
    expect(chat.messages[1]).toMatchObject({ role: 'assistant', content: 'Ответ ассистента.' });
  });

  /*
   * Без памяти «а кто исполнитель?» — вопрос ни о чём. Прошлые реплики уходят
   * модели вместе с новым вопросом: это и есть разговор, а не набор запросов.
   */
  it('второй вопрос уходит вместе с прошлой перепиской', SLOW, async () => {
    gatewaySays('Задача 60225 — про кружок «завершить».');
    const { chatId } = await ask('Найди задачу 60225');

    sentBodies = [];
    gatewaySays('Исполнитель — Клод Разработчик.');
    await ask('А кто исполнитель?', chatId);

    const messages = sentBodies[0]?.messages as Array<{ role: string; content: string }>;
    expect(messages.map((m) => m.content)).toContain('Найди задачу 60225');
    expect(messages.map((m) => m.content)).toContain('Задача 60225 — про кружок «завершить».');
    expect(messages.at(-1)?.content).toBe('А кто исполнитель?');
  });

  it('чужой разговор продолжить нельзя', SLOW, async () => {
    gatewaySays('Ответ.');
    const { chatId } = await ask('Мой вопрос');
    const acc = (await pool.query('SELECT id FROM accounts ORDER BY id LIMIT 1')).rows[0].id;
    const stranger = Number((await pool.query(
      `INSERT INTO users (account_id, login, name, surname, role, kind, status, password_hash)
       VALUES ($1, $2, 'Чужой', 'Человек', 'member', 'staff', 'active', 'x') RETURNING id`,
      [acc, `chatroute-${Date.now()}`]
    )).rows[0].id);
    await pool.query('UPDATE ai_chats SET user_id = $2 WHERE id = $1', [chatId, stranger]);

    const res = await fetch(`${base}/api/ai/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: 'Подслушиваю', chatId }),
    });

    expect(res.status).toBe(404);
    await pool.query('DELETE FROM ai_chats WHERE id = $1', [chatId]);
    await pool.query('DELETE FROM users WHERE id = $1', [stranger]);
  });

  it('разговор удаляется по просьбе', SLOW, async () => {
    gatewaySays('Ответ.');
    const { chatId } = await ask('На удаление');

    const res = await fetch(`${base}/api/ai/chats/${chatId}`, { method: 'DELETE' });

    expect(res.status).toBe(200);
    const after = await fetch(`${base}/api/ai/chats/${chatId}`);
    expect(after.status).toBe(404);
  });
});
