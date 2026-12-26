import { afterAll, afterEach, beforeAll, beforeEach, describe, it, expect, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import { aiRouter } from '../src/ai/agents.js';

/**
 * Панель AI Ask: что доходит до человека — ответ, отказ или обещание, которого
 * платформа не выполнит.
 *
 * Молчание ИИ-шлюза — не поломка платформы, и говорить о нём надо человеческим
 * языком.
 *
 * 14.09.2026 на боевом два вопроса подряд получили красную плашку «Внутренняя
 * ошибка»: шлюз не уложился в отведённое время, ошибка долетела до общего
 * обработчика, а тот справедливо прячет подробности любой пятисотки. Человеку
 * при этом не сказали ни что случилось, ни что делать — а делать надо всего
 * лишь повторить вопрос.
 *
 * Сеть подменяем: тест не должен зависеть от служебного шлюза.
 */

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  req.auth = { userId: 1, accountId: 1, role: 'admin', login: 't', isStaff: true } as never;
  next();
});
app.use('/api', aiRouter);

let server: Server;
let base = '';
const saved: Record<string, string | undefined> = {};
const ENV_KEYS = ['AI_PROVIDER', 'AI_API_KEY', 'AI_BASE_URL', 'AI_MODEL', 'AI_TIMEOUT_MS'] as const;

beforeAll(async () => {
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
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  }
  vi.unstubAllGlobals();
});

/** Ответ панели AI Ask на вопрос при заданном поведении шлюза. */
async function ask(prompt: string): Promise<{ status: number; body: { error?: string; text?: string } }> {
  const res = await fetch(`${base}/api/ai/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt }),
  });
  return { status: res.status, body: (await res.json()) as { error?: string; text?: string } };
}

describe('панель AI Ask, когда шлюз молчит', () => {
  it('отвечает 503 и объясняет, что делать', async () => {
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL, init?: RequestInit) => {
      if (String(url).includes('gateway.test')) throw new Error('fetch failed');
      return realFetch(url, init);
    }));

    const { status, body } = await ask('У нас есть свагер?');

    expect(status).toBe(503);
    expect(body.error).toMatch(/ИИ/);
    expect(body.error).toMatch(/повтор/i);
    // Внутренности шлюза наружу не уезжают: ни адреса, ни текста драйвера.
    expect(body.error).not.toContain('gateway.test');
    expect(body.error).not.toBe('Внутренняя ошибка');
  });

  /*
   * Панель ходит без agentId, и инструменты ей положены: иначе на «найди таск»
   * ассистент отвечает «доступа к вашим системам у меня нет». Инструкция
   * должна этому соответствовать — обещание и возможность идут вместе.
   */
  it('панели даёт и инструменты, и инструкцию про них', async () => {
    const realFetch = globalThis.fetch;
    let system = '';
    let toolNames: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL, init?: RequestInit) => {
      if (!String(url).includes('gateway.test')) return realFetch(url, init);
      const body = JSON.parse(String(init?.body)) as {
        messages: Array<{ role: string; content: string }>;
        tools?: Array<{ function?: { name?: string } }>;
      };
      system = body.messages.find((m) => m.role === 'system')?.content ?? '';
      toolNames = (body.tools ?? []).map((t) => t.function?.name ?? '');
      return new Response(
        JSON.stringify({ choices: [{ message: { content: 'ок' } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }));

    await ask('Найди таск 60225');

    expect(system).toMatch(/инструмент/i);
    expect(toolNames).toContain('search_records');
  });

  it('обычный ответ шлюза доходит до человека без изменений', async () => {
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL, init?: RequestInit) => {
      if (!String(url).includes('gateway.test')) return realFetch(url, init);
      return new Response(
        JSON.stringify({ choices: [{ message: { content: 'Swagger — это описание API.' } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }));

    const { status, body } = await ask('У нас есть свагер?');

    expect(status).toBe(200);
    expect(body.text).toBe('Swagger — это описание API.');
  });
});
