import { createHash } from 'node:crypto';
import type { Server } from 'node:http';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bypassQuery } from '../src/db.js';
import { mcpRouter } from '../src/mcp/routes.js';
import { keyExpiryTick } from '../src/mcp/key-expiry-notify.js';

/**
 * Срок действия ключей MCP на живой базе (№60679, решение владельца 16.10.2026).
 *
 * Просроченный ключ получает HTTP 401 «Срок действия ключа истёк», живой —
 * работает как раньше. Предупреждение за 7 дней уходит владельцу ключа и
 * администраторам один раз: второй проход проверки его не повторяет.
 *
 * Строки помечаются маркером прогона и убираются в afterAll.
 */

const SLOW = { timeout: 60000 };
const MARK = `KEYEXP-${Date.now()}`;
const ACC = 1;
const hash = (raw: string): string => createHash('sha256').update(raw).digest('hex');
const EXPIRED_TOKEN = `mcp_${MARK}_expired`;
const LIVE_TOKEN = `mcp_${MARK}_live`;

const app = express();
app.use(express.json());
app.use('/api', mcpRouter);

let server: Server;
let base = '';
let agentId = 0;

async function rpc(token: string): Promise<{ status: number; body: Record<string, any> }> {
  const res = await fetch(`${base}/api/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

beforeAll(async () => {
  agentId = Number((await bypassQuery(
    `INSERT INTO users (account_id, login, name, role, kind, status)
     VALUES ($1, $2, 'Агент для проверки срока ключа', 'admin', 'agent', 'active') RETURNING id`,
    [ACC, MARK.toLowerCase()]
  )).rows[0].id);
  await bypassQuery(
    `INSERT INTO api_keys (account_id, user_id, name, token_hash, expires_at)
     VALUES ($1, $2, $3, $4, now() - interval '1 day'),
            ($1, $2, $5, $6, now() + interval '3 days')`,
    [ACC, agentId, `${MARK}-expired`, hash(EXPIRED_TOKEN), `${MARK}-live`, hash(LIVE_TOKEN)]
  );
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      const addr = server.address();
      base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
      resolve();
    });
  });
}, SLOW.timeout);

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await bypassQuery(`DELETE FROM notifications WHERE type = 'api_key' AND text LIKE $1`, [`%${MARK}%`]);
  await bypassQuery('DELETE FROM api_keys WHERE user_id = $1', [agentId]);
  await bypassQuery('DELETE FROM users WHERE id = $1', [agentId]);
}, SLOW.timeout);

describe('срок действия ключа MCP', () => {
  it('просроченный ключ — HTTP 401 «Срок действия ключа истёк», без отметки использования', async () => {
    const { status, body } = await rpc(EXPIRED_TOKEN);
    expect(status).toBe(401);
    expect(body.error).toMatchObject({ code: -32000, message: 'Срок действия ключа истёк' });
    expect(body.error.data).toMatchObject({ reason: 'key_expired' });
    const used = (await bypassQuery('SELECT last_used_at FROM api_keys WHERE token_hash = $1', [hash(EXPIRED_TOKEN)])).rows[0];
    expect(used.last_used_at).toBeNull();
  }, SLOW.timeout);

  it('живой ключ работает как раньше', async () => {
    const { status, body } = await rpc(LIVE_TOKEN);
    expect(status).toBe(200);
    expect(body.error).toBeUndefined();
    expect(Array.isArray(body.result?.tools)).toBe(true);
  }, SLOW.timeout);

  it('неизвестный ключ остаётся прежним отказом, а не «истёк»', async () => {
    const { status, body } = await rpc(`mcp_${MARK}_unknown`);
    expect(status).toBe(200);
    expect(body.error.message).not.toContain('истёк');
  }, SLOW.timeout);

  it('за 7 дней до конца — уведомление владельцу ключа и администратору, один раз', async () => {
    await keyExpiryTick();
    const sent = async () => (await bypassQuery(
      `SELECT n.user_id AS "userId", u.role, u.kind FROM notifications n JOIN users u ON u.id = n.user_id
        WHERE n.type = 'api_key' AND n.text LIKE $1`,
      [`%${MARK}-live%`]
    )).rows as Array<{ userId: number; role: string; kind: string }>;
    const first = await sent();
    expect(first.some((n) => Number(n.userId) === agentId)).toBe(true);
    expect(first.some((n) => ['owner', 'admin'].includes(n.role) && n.kind !== 'agent')).toBe(true);
    // Просроченный ключ предупреждения не получает: о нём говорит отказ 401.
    const expiredNotes = (await bypassQuery(
      `SELECT 1 FROM notifications WHERE type = 'api_key' AND text LIKE $1`, [`%${MARK}-expired%`]
    )).rowCount;
    expect(expiredNotes).toBe(0);

    await keyExpiryTick();
    expect((await sent()).length).toBe(first.length);
    const flag = (await bypassQuery('SELECT expiry_notified_at FROM api_keys WHERE token_hash = $1', [hash(LIVE_TOKEN)])).rows[0];
    expect(flag.expiry_notified_at).not.toBeNull();
  }, SLOW.timeout);
});
