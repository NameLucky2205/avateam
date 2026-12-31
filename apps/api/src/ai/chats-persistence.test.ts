import express from 'express';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { pool, runWithAccount } from '../db.js';

const { runChatTool } = vi.hoisted(() => ({ runChatTool: vi.fn() }));
vi.mock('./chat-tools.js', async (original) => {
  const actual = await original<typeof import('./chat-tools.js')>();
  return { ...actual, runChatTool };
});
vi.mock('./assistant-invoke.js', async (original) => ({
  ...(await original<object>()),
  invokeAssistantTool: (name: string, args: Record<string, unknown>, viewer: unknown) => runChatTool(name, args, viewer),
}));

import { aiRouter } from './agents.js';
import {
  appendAssistantMessage, appendUserMessage, claimActionExecution, createChat, getChat,
  isActionExecuted, markActionExecuted, recentMessages, releaseActionClaim,
} from './chats.js';

const SLOW = { timeout: 30_000 };
const MARK = `AI-PERSIST-${Date.now()}`;

let accId = 0;
let me = 0;
let other = 0;

beforeAll(async () => {
  accId = Number((await pool.query('SELECT id FROM accounts ORDER BY id LIMIT 1')).rows[0].id);
  const makeUser = async (suffix: string, name: string): Promise<number> => Number((await pool.query(
    `INSERT INTO users (account_id, login, name, surname, role, kind, status, password_hash)
     VALUES ($1, $2, $3, 'Тест', 'member', 'staff', 'active', 'x') RETURNING id`,
    [accId, `${MARK}-${suffix}`.toLowerCase(), name],
  )).rows[0].id);
  me = await makeUser('me', 'Владелец чата');
  other = await makeUser('other', 'Сосед');
}, 30_000);

afterAll(async () => {
  await pool.query('DELETE FROM ai_chats WHERE user_id = $1 OR user_id = $2', [me, other]);
  await pool.query('DELETE FROM users WHERE id = $1 OR id = $2', [me, other]);
}, 30_000);

describe('AI persistence: executed actions (AI-01) & 152-ФЗ piiRedactedCount (AI-02)', () => {
  it('сохраняет и восстанавливает piiRedactedCount с и без references, не ломая формат refs', SLOW, async () => {
    await runWithAccount(accId, async () => {
      const chat = await createChat(me, 'Проверка 152-ФЗ');
      await appendUserMessage(chat.id, me, 'Покажи контакты');
      const m1 = await appendAssistantMessage(
        chat.id, me, 'Почта: a@b.ru', undefined,
        [{ id: 10, title: 'Контакт', objectTypeKey: 'contact', statusName: 'Активен' }],
        3,
      );
      const m2 = await appendAssistantMessage(chat.id, me, 'Только ПДн без ссылок', undefined, undefined, 2);
      const m3 = await appendAssistantMessage(
        chat.id, me, 'Обычный ответ без ПДн', undefined,
        [{ id: 11, title: 'Задача', objectTypeKey: 'task', statusName: null }],
        0,
      );

      expect(m1).toBeGreaterThan(0);
      expect(m2).toBeGreaterThan(m1);
      expect(m3).toBeGreaterThan(m2);

      const loaded = await getChat(chat.id, me);
      const assistants = loaded!.messages.filter((m) => m.role === 'assistant');
      expect(assistants[0]).toMatchObject({
        id: m1,
        piiRedactedCount: 3,
        references: [{ id: 10, title: 'Контакт', objectTypeKey: 'contact', statusName: 'Активен' }],
      });
      expect(assistants[1]).toMatchObject({ id: m2, piiRedactedCount: 2 });
      expect(assistants[1]?.references).toBeUndefined();
      expect(assistants[2]).toMatchObject({
        id: m3,
        references: [{ id: 11, title: 'Задача', objectTypeKey: 'task', statusName: null }],
      });
      expect(assistants[2]?.piiRedactedCount).toBeUndefined();

      const recent = await recentMessages(chat.id, me, 10);
      expect(recent.find((m) => m.id === m1)?.references?.[0]?.id).toBe(10);
      expect(recent.find((m) => m.id === m1)?.piiRedactedCount).toBe(3);
    });
  });

  it('помечает только выбранное действие выполненным и изолирует от другого пользователя', SLOW, async () => {
    await runWithAccount(accId, async () => {
      const chat = await createChat(me, 'Два действия');
      await appendUserMessage(chat.id, me, 'Сделай два действия');
      const messageId = await appendAssistantMessage(chat.id, me, 'Подтвердите:', [
        { tool: 'add_comment', title: 'Комментарий 1', args: { recordId: 1, text: 'a' } },
        { tool: 'add_comment', title: 'Комментарий 2', args: { recordId: 1, text: 'b' } },
      ]);

      // Владелец захватывает действие 0 и получает уникальный claimId + сохранённый action.
      const claim = await claimActionExecution(chat.id, messageId, 0, me);
      expect(claim.status).toBe('claimed');
      if (claim.status !== 'claimed') throw new Error('expected claimed');
      expect(claim.claimId.length).toBeGreaterThan(0);
      expect(claim.action).toMatchObject({ tool: 'add_comment', args: { recordId: 1, text: 'a' } });

      // Чужой пользователь или устаревший claimId не могут пометить действие выполненным или снять блокировку.
      expect(await markActionExecuted(chat.id, messageId, 0, other, claim.claimId)).toBe(false);
      expect(await markActionExecuted(chat.id, messageId, 0, me, 'wrong-claim-id')).toBe(false);
      expect(await releaseActionClaim(chat.id, messageId, 0, me, 'wrong-claim-id')).toBe(false);
      expect(await isActionExecuted(chat.id, messageId, 0, me)).toBe(false);

      // Владелец с верным claimId помечает действие 0 — действие 1 остаётся невыполненным.
      expect(await markActionExecuted(chat.id, messageId, 0, me, claim.claimId)).toBe(true);
      expect(await isActionExecuted(chat.id, messageId, 0, me)).toBe(true);
      expect(await isActionExecuted(chat.id, messageId, 1, me)).toBe(false);

      // За пределами массива — безопасно false.
      expect(await markActionExecuted(chat.id, messageId, 99, me, claim.claimId)).toBe(false);

      const loaded = await getChat(chat.id, me);
      const msg = loaded!.messages.find((m) => m.id === messageId)!;
      expect(msg.actions?.[0]?.executed).toBe(true);
      expect((msg.actions?.[0] as Record<string, unknown> | undefined)?.claimId).toBeUndefined();
      expect(msg.actions?.[1]?.executed).toBeUndefined();
    });
  });

  it('POST /api/ai/act сохраняет executed: true и возвращает 409 при повторном запуске', SLOW, async () => {
    runChatTool.mockReset();
    runChatTool.mockResolvedValue({ ok: true });

    let chatId = 0;
    let messageId = 0;
    await runWithAccount(accId, async () => {
      const chat = await createChat(me, 'Выполнение действия через HTTP');
      chatId = chat.id;
      await appendUserMessage(chatId, me, 'Оставь комментарий');
      messageId = await appendAssistantMessage(chatId, me, 'Подтвердите:', [
        { tool: 'add_comment', title: 'Оставить комментарий', args: { recordId: 5, text: 'Привет' } },
      ]);
    });

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.auth = { userId: me, accountId: accId, role: 'member', login: 'me', isStaff: true } as never;
      runWithAccount(accId, () => next());
    });
    app.use('/api', aiRouter);

    let srv!: Server;
    await new Promise<void>((resolve) => { srv = app.listen(0, '127.0.0.1', resolve); });
    const addr = srv.address();
    const base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    const proposalId = await runWithAccount(accId, async () => Number((await pool.query(
      `INSERT INTO ai_action_proposals (account_id, user_id, chat_id, message_id, action_index, tool, args, args_hash, preview, expires_at)
       VALUES ($1, $2, $3, $4, 0, 'add_comment', '{"recordId":5,"text":"Привет"}'::jsonb, 'test', '{}'::jsonb, now() + interval '1 day')
       RETURNING id`,
      [accId, me, chatId, messageId],
    )).rows[0].id));

    try {
      const first = await fetch(`${base}/api/ai/act`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ proposalId }),
      });
      expect(first.status).toBe(200);
      expect(runChatTool).toHaveBeenCalledTimes(1);

      // Повторное выполнение того же действия отклоняется 409 и не вызывает инструмент повторно.
      const second = await fetch(`${base}/api/ai/act`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ proposalId }),
      });
      expect(second.status).toBe(409);
      expect(runChatTool).toHaveBeenCalledTimes(1);

      // GET /api/ai/chats/:id возвращает executed: true.
      const historyRes = await fetch(`${base}/api/ai/chats/${chatId}`);
      expect(historyRes.status).toBe(200);
      const body = await historyRes.json() as { messages: Array<{ id: number; actions?: Array<{ executed?: boolean }> }> };
      expect(body.messages.find((m) => m.id === messageId)?.actions?.[0]?.executed).toBe(true);
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  it('#627 POST /api/ai/act prevents double execution under concurrent confirmations (atomic SQL claim)', SLOW, async () => {
    let releaseTool!: () => void;
    const toolBarrier = new Promise<void>((resolve) => { releaseTool = resolve; });
    runChatTool.mockReset();
    runChatTool.mockImplementation(async () => {
      await toolBarrier;
      return { id: 9001 };
    });

    let chatId = 0;
    let messageId = 0;
    await runWithAccount(accId, async () => {
      const chat = await createChat(me, 'Гонка подтверждения');
      chatId = chat.id;
      await appendUserMessage(chatId, me, 'Создай задачу');
      messageId = await appendAssistantMessage(chatId, me, 'Подтвердите:', [
        { tool: 'add_comment', title: 'Оставить комментарий', args: { recordId: 5, text: 'Без дублей' } },
      ]);
    });

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.auth = { userId: me, accountId: accId, role: 'member', login: 'me', isStaff: true } as never;
      runWithAccount(accId, () => next());
    });
    app.use('/api', aiRouter);

    let srv!: Server;
    await new Promise<void>((resolve) => { srv = app.listen(0, '127.0.0.1', resolve); });
    const addr = srv.address();
    const base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    const proposalId = await runWithAccount(accId, async () => Number((await pool.query(
      `INSERT INTO ai_action_proposals (account_id, user_id, chat_id, message_id, action_index, tool, args, args_hash, preview, expires_at)
       VALUES ($1, $2, $3, $4, 0, 'add_comment', '{"recordId":5,"text":"Без дублей"}'::jsonb, 'test', '{}'::jsonb, now() + interval '1 day')
       RETURNING id`,
      [accId, me, chatId, messageId],
    )).rows[0].id));
    try {
      const payload = JSON.stringify({ proposalId });
      // Отправляем 5 одновременных подтверждений до завершения инструмента.
      const pending = Array.from({ length: 5 }, () => fetch(`${base}/api/ai/act`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: payload,
      }));
      // Даём всем запросам дойти до атомарного UPDATE в PostgreSQL, затем отпускаем инструмент.
      await new Promise((r) => setTimeout(r, 80));
      releaseTool();

      const responses = await Promise.all(pending);
      const statuses = responses.map((r) => r.status).sort((a, b) => a - b);
      expect(statuses).toEqual([200, 409, 409, 409, 409]);
      expect(runChatTool).toHaveBeenCalledTimes(1);

      // Внутренние поля блокировки не протекают в GET /api/ai/chats/:id.
      const loaded = await runWithAccount(accId, () => getChat(chatId, me));
      const action = loaded?.messages.find((m) => m.id === messageId)?.actions?.[0] as Record<string, unknown> | undefined;
      expect(action?.executed).toBe(true);
      expect(action?.executing).toBeUndefined();
      expect(action?.executingAt).toBeUndefined();
      expect(action?.claimId).toBeUndefined();
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  it('#627 rejects raw tool/args without proposalId and marks proposal failed on tool error', SLOW, async () => {
    runChatTool.mockReset();
    runChatTool.mockRejectedValueOnce(Object.assign(new Error('Временный сбой'), { status: 500 }));

    let chatId = 0;
    let messageId = 0;
    let proposalId = 0;
    await runWithAccount(accId, async () => {
      const chat = await createChat(me, 'Сбой предложения');
      chatId = chat.id;
      await appendUserMessage(chatId, me, 'Добавь комментарий');
      messageId = await appendAssistantMessage(chatId, me, 'Подтвердите:', [
        { tool: 'add_comment', title: 'Комментарий', args: { recordId: 5, text: 'Retry' } },
      ]);
      // Чужой пользователь не может захватить действие.
      expect(await claimActionExecution(chatId, messageId, 0, other)).toEqual({ status: 'not_found' });
      expect(await releaseActionClaim(chatId, messageId, 0, other, 'any-claim-id')).toBe(false);
      proposalId = Number((await pool.query(
        `INSERT INTO ai_action_proposals (account_id, user_id, chat_id, message_id, action_index, tool, args, args_hash, preview, expires_at)
         VALUES ($1, $2, $3, $4, 0, 'add_comment', '{"recordId":5,"text":"Retry"}'::jsonb, 'test', '{}'::jsonb, now() + interval '1 day')
         RETURNING id`,
        [accId, me, chatId, messageId],
      )).rows[0].id);
    });

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.auth = { userId: me, accountId: accId, role: 'member', login: 'me', isStaff: true } as never;
      runWithAccount(accId, () => next());
    });
    app.use('/api', aiRouter);
    app.use((err: Error & { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(err.status ?? 500).json({ error: err.message });
    });

    let srv!: Server;
    await new Promise<void>((resolve) => { srv = app.listen(0, '127.0.0.1', resolve); });
    const addr = srv.address();
    const base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    try {
      // Передача tool/args без proposalId отклоняется 400.
      const tampered = await fetch(`${base}/api/ai/act`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          tool: 'add_comment',
          args: { recordId: 999, text: 'Tampered' },
          chatId,
          messageId,
          actionIndex: 0,
        }),
      });
      expect(tampered.status).toBe(400);
      expect(runChatTool).toHaveBeenCalledTimes(0);

      // При сбое инструмента предложение переводится в failed и повторный вызов даёт 409.
      const failed = await fetch(`${base}/api/ai/act`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ proposalId }),
      });
      expect(failed.status).toBe(500);

      const retried = await fetch(`${base}/api/ai/act`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ proposalId }),
      });
      expect(retried.status).toBe(409);
      expect(runChatTool).toHaveBeenCalledTimes(1);
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });
});
