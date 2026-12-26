import { afterAll, describe, it, expect } from 'vitest';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { notifyMany } from '../notifications.js';
import {
  createTelegramLinkCode, telegramLinkStatus, tryRedeemTelegramLinkCode, unlinkTelegram,
} from './telegram-link.js';

// TASK-72: миграция users.telegram_chat_id + привязка кодом (0070). Живая БД,
// тот же подход, что в records-rbac.test.ts/search.test.ts. TELEGRAM_BOT_TOKEN
// не задан в тестовом окружении — sendTelegram внутри tryRedeemTelegramLinkCode
// сам уходит в офлайн-safe false (см. channels/telegram.test.ts), поэтому
// подтверждающее сообщение боту здесь не мокается — оно просто не отправляется.

const MARK = `TGLINK${Date.now()}`;
const userIds: number[] = [];

async function makeUser(label: string): Promise<number> {
  const acc = await accountId();
  const id = (await pool.query(
    `INSERT INTO users (account_id, login, name) VALUES ($1,$2,$3) RETURNING id`,
    [acc, `${MARK}${label}`, label]
  )).rows[0].id as number;
  userIds.push(id);
  return id;
}

describe('привязка Telegram кодом', () => {
  it('верный код привязывает chat_id; неверный/просроченный — false', async () => {
    const userId = await makeUser('basic');
    const { code, expiresAt } = await createTelegramLinkCode(userId);
    expect(code).toMatch(/^[A-Z0-9]{6}$/);
    expect(new Date(expiresAt).getTime()).toBeGreaterThan(Date.now());

    expect(await tryRedeemTelegramLinkCode('WRONG1', '111')).toBe(false);

    expect(await tryRedeemTelegramLinkCode(code, '111222333')).toBe(true);
    expect(await telegramLinkStatus(userId)).toEqual({ linked: true });

    // Код одноразовый: повторное предъявление ничего не находит.
    expect(await tryRedeemTelegramLinkCode(code, '999')).toBe(false);
  });

  it('текст, не похожий на код (обычное сообщение), не трогает БД — false', async () => {
    expect(await tryRedeemTelegramLinkCode('Привет, у меня проблема с задачей!', '555')).toBe(false);
  });

  it('повторная привязка того же чата переносит его на нового пользователя', async () => {
    const userA = await makeUser('reassign-a');
    const userB = await makeUser('reassign-b');
    const chatId = `${MARK}-chat`;

    const codeA = await createTelegramLinkCode(userA);
    expect(await tryRedeemTelegramLinkCode(codeA.code, chatId)).toBe(true);
    expect(await telegramLinkStatus(userA)).toEqual({ linked: true });

    const codeB = await createTelegramLinkCode(userB);
    expect(await tryRedeemTelegramLinkCode(codeB.code, chatId)).toBe(true);

    // Чат "переехал": у A его больше нет, у B — есть.
    expect(await telegramLinkStatus(userA)).toEqual({ linked: false });
    expect(await telegramLinkStatus(userB)).toEqual({ linked: true });
  });

  it('unlinkTelegram сбрасывает привязку', async () => {
    const userId = await makeUser('unlink');
    const { code } = await createTelegramLinkCode(userId);
    await tryRedeemTelegramLinkCode(code, `${MARK}-unlink-chat`);
    expect(await telegramLinkStatus(userId)).toEqual({ linked: true });

    await unlinkTelegram(userId);
    expect(await telegramLinkStatus(userId)).toEqual({ linked: false });
  });
});

describe('notifyMany: telegram_sent_at — дедупликация доставки', () => {
  it('без привязки Telegram — сразу помечается как закрытая (not NULL)', async () => {
    const userId = await makeUser('notify-unlinked');
    const acc = await accountId();
    await notifyMany(acc, [userId], 'comment', 'Тестовое уведомление', null);

    const row = (await pool.query(
      'SELECT telegram_sent_at AS "sentAt" FROM notifications WHERE user_id=$1 ORDER BY id DESC LIMIT 1',
      [userId]
    )).rows[0] as { sentAt: string | null };
    expect(row.sentAt).not.toBeNull();
  });

  it('с привязкой Telegram — остаётся NULL (ждёт доставки воркером)', async () => {
    const userId = await makeUser('notify-linked');
    const { code } = await createTelegramLinkCode(userId);
    await tryRedeemTelegramLinkCode(code, `${MARK}-notify-chat`);

    const acc = await accountId();
    await notifyMany(acc, [userId], 'comment', 'Тестовое уведомление 2', null);

    const row = (await pool.query(
      'SELECT telegram_sent_at AS "sentAt" FROM notifications WHERE user_id=$1 ORDER BY id DESC LIMIT 1',
      [userId]
    )).rows[0] as { sentAt: string | null };
    expect(row.sentAt).toBeNull();
  });
});

describe('notifyMany: исчезнувший получатель не роняет вставку остальным (GitLab #302)', () => {
  const countFor = async (ids: number[], text: string): Promise<number[]> => (await pool.query(
    'SELECT user_id FROM notifications WHERE user_id = ANY($1::bigint[]) AND text = $2 ORDER BY user_id', [ids, text]
  )).rows.map((r: { user_id: number | string }) => Number(r.user_id));

  it('удалённого сотрудника пропускает, живому вставляет — без ошибки внешнего ключа', async () => {
    const alive = await makeUser('notify-alive');
    const gone = await makeUser('notify-gone');
    // Ровно гонка из #302: id уже выбран получателем, а сотрудника удалили.
    await pool.query('DELETE FROM users WHERE id = $1', [gone]);

    const acc = await accountId();
    const text = `${MARK} исчезнувший получатель`;
    await expect(notifyMany(acc, [gone, alive], 'sla', text, null)).resolves.toBeUndefined();
    expect(await countFor([gone, alive], text)).toEqual([alive]);
  });

  it('сотрудника удаляют прямо во время вставки — остальные своё получают', async () => {
    const alive = await makeUser('notify-race-alive');
    const gone = await makeUser('notify-race-gone');
    const acc = await accountId();
    const text = `${MARK} удаление во время вставки`;
    const other = await pool.connect();
    try {
      await other.query('BEGIN');
      await other.query('DELETE FROM users WHERE id = $1', [gone]);
      // Удаление ещё не зафиксировано: вставка сотрудника видит и ждёт, чем оно кончится.
      const sent = notifyMany(acc, [gone, alive], 'sla', text, null);
      const outcome = expect(sent).resolves.toBeUndefined();
      await new Promise((done) => { setTimeout(done, 300); });
      await other.query('COMMIT');
      await outcome;
    } finally {
      await other.query('ROLLBACK').catch(() => {});
      other.release();
    }
    expect(await countFor([gone, alive], text)).toEqual([alive]);
  });

  it('отключённому сотруднику не пишет', async () => {
    const alive = await makeUser('notify-active');
    const blocked = await makeUser('notify-blocked');
    await pool.query(`UPDATE users SET status = 'blocked' WHERE id = $1`, [blocked]);

    const acc = await accountId();
    const text = `${MARK} отключённый получатель`;
    await notifyMany(acc, [blocked, alive], 'sla', text, null);
    expect(await countFor([blocked, alive], text)).toEqual([alive]);
  });
});

afterAll(async () => {
  try {
    if (userIds.length) {
      await pool.query('DELETE FROM notifications WHERE user_id = ANY($1::bigint[])', [userIds]);
      await pool.query('DELETE FROM users WHERE id = ANY($1::bigint[])', [userIds]);
    }
  } catch { /* ignore cleanup failure */ }
  await pool.end();
});
