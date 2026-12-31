import { afterAll, afterEach, beforeAll, beforeEach, describe, it, expect, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import { aiRouter } from '../src/ai/agents.js';
import { pool } from '../src/db.js';
import { testActorId } from './task-fixture.js';

/**
 * Ассистент, который ищет сам и меняет только с разрешения.
 *
 * Панель AI Ask до сих пор умела разговаривать и больше ничего: «найди таск
 * 60225» получало вежливое «у меня нет доступа к вашим системам». Инструменты
 * были, но шлюз не отдаёт вызовы структурно — он пишет их текстом, и никто
 * этот текст не разбирал.
 *
 * Теперь: читающий инструмент ассистент исполняет сам, пишущий — возвращает
 * человеку карточкой действия и ждёт нажатия. Шлюз подменяем: тест проверяет
 * нашу механику, а не сообразительность модели.
 */

const SLOW = { timeout: 60000 };

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  req.auth = { userId: actorId, accountId: 1, role: 'owner', login: 'tester', isStaff: true } as never;
  next();
});
app.use('/api', aiRouter);
/*
 * Тот же последний рубеж, что в server.ts: ошибки домена («у задачи должен быть
 * исполнитель») уходят наружу как JSON со своим статусом. Без него express
 * отдаёт HTML, и тест проверяет не то, что видит браузер.
 */
app.use((err: { status?: number; message?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  res.status(err?.status ?? 500).json({ error: err?.message ?? 'Внутренняя ошибка' });
});

let server: Server;
let base = '';
let actorId = 1;
const saved: Record<string, string | undefined> = {};
const ENV_KEYS = ['AI_PROVIDER', 'AI_API_KEY', 'AI_BASE_URL', 'AI_MODEL'] as const;

/** Ответы шлюза по порядку: один на каждый шаг разговора. */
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


async function insertProposal(userId: number, tool: string, args: Record<string, unknown>): Promise<number> {
  const { rows } = await pool.query(
    `INSERT INTO ai_action_proposals (account_id, user_id, tool, args, args_hash, preview, expires_at)
     VALUES (1, $1, $2, $3::jsonb, 'test', '{}'::jsonb, now() + interval '1 day') RETURNING id`,
    [userId, tool, JSON.stringify(args)],
  );
  return Number(rows[0].id);
}

let sentBodies: Array<Record<string, unknown>> = [];

async function ask(prompt: string): Promise<{ status: number; body: ChatAnswer }> {
  const res = await fetch(`${base}/api/ai/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt }),
  });
  return { status: res.status, body: (await res.json()) as ChatAnswer };
}

interface ChatAnswer {
  text?: string;
  actions?: Array<{ tool: string; title: string; args: Record<string, unknown>; proposalId?: number; preview?: unknown }>;
  error?: string;
}

beforeAll(async () => {
  actorId = await testActorId();
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      const addr = server.address();
      base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
      resolve();
    });
  });
});

afterAll(async () => {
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

describe('ассистент ищет сам', () => {
  it('исполняет читающий инструмент и отвечает по его результату', SLOW, async () => {
    gatewaySays(
      '<tool_call>{"name": "list_object_types", "arguments": {}}</tool_call>',
      'В системе есть типы записей — задачи, сделки и другие.',
    );

    const { status, body } = await ask('Какие типы записей у нас есть?');

    expect(status).toBe(200);
    expect(body.text).toContain('типы записей');
    // Второй заход к шлюзу несёт результат инструмента — иначе модели не на чем отвечать.
    const second = sentBodies[1]?.messages as Array<{ role: string }> | undefined;
    expect(second?.some((m) => m.role === 'tool')).toBe(true);
  });

  it('даёт модели схемы инструментов', SLOW, async () => {
    gatewaySays('Готово.');

    await ask('Привет');

    const tools = sentBodies[0]?.tools as Array<{ function?: { name?: string } }> | undefined;
    expect(tools?.some((t) => t.function?.name === 'search_records')).toBe(true);
  });
});

describe('ассистент не меняет данные молча', () => {
  it('создание задачи возвращает действием, а не результатом', SLOW, async () => {
    const title = `АССИСТЕНТ-${Date.now()}`;
    gatewaySays(
      `<tool_call>{"name": "create_record", "arguments": {"objectTypeKey": "task", "title": "${title}", "assigneeIds": [${actorId}], "dueAt": "2026-10-02T12:00:00Z"}}</tool_call>`,
    );

    const { body } = await ask(`Создай задачу ${title}`);

    expect(body.actions).toHaveLength(1);
    expect(body.actions?.[0]?.tool).toBe('create_record');
    expect(body.actions?.[0]?.title).toContain(title);

    const found = await pool.query('SELECT id FROM records WHERE title = $1', [title]);
    expect(found.rowCount).toBe(0);
  });

  /*
   * Задача не заводится без исполнителя и срока — это правило домена, а не
   * каприз схемы. Ассистент подчиняется ему наравне с человеком: действие
   * проходит ровно через ту же проверку, что и создание задачи руками.
   */
  it('подтверждённое действие выполняется и возвращает запись', SLOW, async () => {
    const title = `АССИСТЕНТ-ОК-${Date.now()}`;
    const dueAt = new Date(Date.now() + 86400000).toISOString();

    const proposalId = await insertProposal(actorId, 'create_record', { objectTypeKey: 'task', title, assigneeIds: [actorId], dueAt });
    const res = await fetch(`${base}/api/ai/act`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ proposalId }),
    });
    const body = (await res.json()) as { ok?: boolean; result?: { id?: number } };

    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);

    const found = await pool.query('SELECT id FROM records WHERE title = $1', [title]);
    expect(found.rowCount).toBe(1);
    if (body.result?.id) await pool.query('DELETE FROM records WHERE id = $1', [body.result.id]);
  });

  /*
   * Имя инструмента приходит из ответа модели, то есть из недоверенного
   * источника: выполнять по нему что попало нельзя.
   */
  it('незнакомое действие отклоняет', SLOW, async () => {
    const res = await fetch(`${base}/api/ai/act`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tool: 'log_tokens', args: {} }),
    });

    expect(res.status).toBe(400);
  });

  it('ответ ассистента сохраняет предложение и отдаёт его id', SLOW, async () => {
    const title = `АССИСТЕНТ-ПРЕДЛ-${Date.now()}`;
    gatewaySays(`<tool_call>{"name": "create_record", "arguments": {"objectTypeKey": "task", "title": "${title}", "assigneeIds": [${actorId}], "dueAt": "2026-10-02T12:00:00Z"}}</tool_call>`);
    const { body } = await ask(`Создай задачу ${title}`);
    expect(body.actions?.[0]?.proposalId).toEqual(expect.any(Number));
    expect(body.actions?.[0]?.preview).toBeTruthy();
  });
});
