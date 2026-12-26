import type { Server } from 'node:http';
import express, { type ErrorRequestHandler } from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import { attachSession } from '../src/auth/middleware.js';
import { createSession } from '../src/auth/sessions.js';
import { bypassQuery, pool, runWithAccount } from '../src/db.js';
import { mcpAdminRouter } from '../src/mcp/access-admin.js';
import { resolveMcpAccess, type McpAccessPolicy } from '../src/mcp/access-policy.js';

// Два собственных аккаунта. Ни один тест не меняет политику общего стенда.
const SLOW = { timeout: 60_000 };
const mark = 'mcp-tenant-' + Date.now();
const accounts: number[] = [];
let acc: number, foreign: number, team: number, otherTeam: number;
let admin: number, owner: number, member: number, client: number, agent: number, other: number, restricted: number;
let key: number, ownerKey: number, otherKey: number;
let server: Server, url: string;
const sessions = new Map<number, string>();
const policy: McpAccessPolicy = {
  version: 0, mode: 'selected', userIds: [], teamIds: [], deniedUserIds: [],
  allowedTools: ['my_tasks'], blockedCategories: ['mail'],
};

async function insert(sql: string, args: unknown[]) {
  return Number((await bypassQuery(sql + ' RETURNING id', args)).rows[0].id);
}
async function request(actor: number, method = 'GET', path = '', body?: unknown) {
  return fetch(url + path, {
    method, headers: { authorization: 'Bearer ' + (sessions.get(actor) ?? ''), 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
const save = (patch: Partial<McpAccessPolicy>) => request(admin, 'PUT', '/policy', { ...policy, ...patch });
const access = (userId: number) => runWithAccount(acc, () => resolveMcpAccess(acc, userId));

beforeAll(async () => {
  for (const suffix of ['a','b']) accounts.push(await insert('INSERT INTO accounts(name) VALUES($1)', [mark + suffix]));
  [acc, foreign] = accounts as [number, number];
  const user = (name: string, role = 'member', kind = 'staff', id = acc) =>
    insert('INSERT INTO users(account_id,login,name,role,kind) VALUES($1,$2,$2,$3,$4)', [id, mark + name, role, kind]);
  admin = await user('admin', 'admin');
  owner = await user('owner', 'owner');
  member = await user('member');
  client = await user('client', 'member', 'client');
  agent = await user('bot', 'admin', 'agent');
  other = await user('other', 'member', 'staff', foreign);
  restricted = await user('restricted', 'admin');
  const roleId = await insert("INSERT INTO permission_roles(account_id,key,name) VALUES($1,'custom','Роль')", [acc]);
  await bypassQuery('UPDATE users SET permission_role_id=$1 WHERE id=$2', [roleId, restricted]);
  team = await insert('INSERT INTO teams(account_id,name) VALUES($1,$2)', [acc, mark]);
  otherTeam = await insert('INSERT INTO teams(account_id,name) VALUES($1,$2)', [foreign, mark]);
  for (const actor of [admin, owner, member, restricted]) sessions.set(actor, await createSession(acc, actor));
  const addKey = (id: number, userId: number) => insert(
    `INSERT INTO api_keys(account_id,user_id,name,token_hash) VALUES($1,$2,'test',$3)`,
    [id, userId, 'hidden-' + mark + userId],
  );
  key = await addKey(acc, member);
  ownerKey = await addKey(acc, owner);
  otherKey = await addKey(foreign, other);
  const app = express();
  app.use(express.json(), attachSession);
  app.use('/api', mcpAdminRouter);
  const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
    res.status(err instanceof ZodError ? 400 : err.status || 500).json({ error: err.message });
  };
  app.use(errorHandler);
  await new Promise<void>(resolve => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      url = 'http://127.0.0.1:' + (typeof addr === 'object' && addr ? addr.port : 0) + '/api/mcp/admin';
      resolve();
    });
  });
}, SLOW.timeout);

beforeEach(async () => {
  await bypassQuery('DELETE FROM mcp_access_policy WHERE account_id=$1', [acc]);
  await bypassQuery('DELETE FROM team_members WHERE team_id=$1', [team]);
  await bypassQuery("UPDATE users SET status='active' WHERE id=$1", [member]);
});

afterAll(async () => {
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  if (!accounts.length) return;
  await bypassQuery('DELETE FROM sessions WHERE account_id=ANY($1::bigint[])', [accounts]);
  await bypassQuery('DELETE FROM users WHERE account_id=ANY($1::bigint[])', [accounts]);
  await bypassQuery('DELETE FROM accounts WHERE id=ANY($1::bigint[])', [accounts]);
}, SLOW.timeout);

describe('Политика MCP организации', () => {
  it('закрывает управление для гостя, участника и администратора с ограничивающей ролью', SLOW, async () => {
    for (const [user, status] of [[0,401],[member,403],[restricted,403]] as const) {
      expect((await request(user)).status).toBe(status);
      expect((await request(user,'PUT','/policy',policy)).status).toBe(status);
      expect((await request(user,'DELETE','/keys/' + otherKey)).status).toBe(status);
    }
  });

  it('проверяет текущую команду, персональный запрет, статус и роль из базы', SLOW, async () => {
    expect((await access(member)).enabled).toBe(false);
    expect((await access(agent)).enabled).toBe(true);
    expect((await save({ teamIds: [team] })).status).toBe(200);
    expect((await access(member)).enabled).toBe(false);
    await bypassQuery('INSERT INTO team_members(team_id,user_id) VALUES($1,$2)', [team, member]);
    expect(await access(member)).toEqual({ enabled: true, allowedTools: ['my_tasks'], blockedCategories: ['mail'] });
    await bypassQuery('DELETE FROM team_members WHERE team_id=$1', [team]);
    expect((await access(member)).enabled).toBe(false);
    await bypassQuery('INSERT INTO team_members(team_id,user_id) VALUES($1,$2)', [team, member]);
    const overlap = { teamIds: [team], userIds: [member], deniedUserIds: [member] };
    const changed = await save({ version: 1, ...overlap });
    expect(changed.status).toBe(200);
    expect(await changed.json()).toMatchObject(overlap);
    expect((await (await request(admin)).json()).policy).toMatchObject(overlap);
    expect((await access(member)).enabled).toBe(false);
    expect((await save({ version: 2, mode: 'all', deniedUserIds: [member] })).status).toBe(200);
    expect((await access(member)).enabled).toBe(false);
    expect((await save({ version: 3, mode: 'all' })).status).toBe(200);
    expect((await access(member)).enabled).toBe(true);
    expect((await access(client)).enabled).toBe(false);
    expect((await access(other)).enabled).toBe(false);
    await bypassQuery("UPDATE users SET status='blocked' WHERE id=$1", [member]);
    expect((await access(member)).enabled).toBe(false);
    expect((await save({ version: 4, mode: 'off', allowedTools: [] })).status).toBe(200);
    expect(await access(owner)).toEqual({ enabled: true, allowedTools: [], blockedCategories: ['mail'] });
    expect((await access(agent)).allowedTools).toEqual([]);
  });

  it('отклоняет чужие ссылки, неизвестные категории и одновременную перезапись', SLOW, async () => {
    for (const invalid of [{ userIds: [other] }, { teamIds: [otherTeam] }, { deniedUserIds: [client] },
      { allowedTools: ['future_tool'] }, { blockedCategories: ['invalid'] }]) {
      expect((await save(invalid)).status).toBe(400);
    }
    const replies = await Promise.all([save({ userIds: [member] }), save({ userIds: [member] })]);
    expect(replies.map(r => r.status).sort()).toEqual([200,409]);
    expect((await access(member)).enabled).toBe(true);
    const hidden = await runWithAccount(foreign, () => pool.query('SELECT account_id FROM mcp_access_policy WHERE account_id=$1', [acc]));
    expect(hidden.rows).toHaveLength(0);
    const audit = await bypassQuery(`SELECT actor_id FROM permission_audit WHERE account_id=$1
      AND event='mcp.policy.changed' AND after_value->'userIds'=$2::jsonb`, [acc, JSON.stringify([member])]);
    expect(audit.rows.some(r => r.actor_id === admin)).toBe(true);
  });

  it('отдаёт только метаданные своего аккаунта и защищает отзыв ключа владельца', SLOW, async () => {
    const overview = await (await request(admin)).json();
    expect(overview.policy).toMatchObject({ version: 0, mode: 'selected', userIds: [] });
    expect(overview.tools).toContainEqual(expect.objectContaining({ name: 'mail_get_message', categories: expect.arrayContaining(['mail']) }));
    expect(JSON.stringify(overview)).not.toContain('hidden-' + mark);
    expect(overview.keys).toHaveLength(2);
    expect(overview.keys).toContainEqual(expect.objectContaining({ id: ownerKey, canRevoke: false }));
    expect(overview.keys).toContainEqual(expect.objectContaining({ id: key, canRevoke: true }));
    expect((await request(admin,'DELETE','/keys/' + otherKey)).status).toBe(404);
    expect((await request(admin,'DELETE','/keys/' + ownerKey)).status).toBe(403);
    expect((await request(owner,'DELETE','/keys/' + ownerKey)).status).toBe(200);
    expect((await request(admin,'DELETE','/keys/' + key)).status).toBe(200);
    expect((await request(admin,'DELETE','/keys/' + key)).status).toBe(404);
    const audit = await bypassQuery("SELECT actor_id FROM permission_audit WHERE account_id=$1 AND event='mcp.key.revoked'", [acc]);
    expect(audit.rows.map(r => r.actor_id).sort()).toEqual([admin,owner].sort());
  });
});
