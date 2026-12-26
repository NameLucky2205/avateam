import { createHash } from 'node:crypto';
import type { Server } from 'node:http';
import express, { type ErrorRequestHandler } from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { attachSession } from '../src/auth/middleware.js';
import { createSession } from '../src/auth/sessions.js';
import { bypassQuery } from '../src/db.js';
import { mcpRouter } from '../src/mcp/routes.js';

const SLOW = { timeout: 60000 };
const mark = 'mcp-personal-' + Date.now();
let acc: number, userId: number, adminId: number, teamId: number;
let session: string, manager: string, base: string, server: Server;
const keyRequest = { name: 'Чтение задач', ttlDays: 30, roleLimit: 'member', allowedTools: ['my_tasks'] };
const tools = ['my_tasks', 'get_record', 'mail_get_message', 'contract_list', 'list_users', 'list_attachments'];

async function insert(sql: string, args: unknown[]) {
  return Number((await bypassQuery(sql + ' RETURNING id', args)).rows[0].id);
}
function http(token: string, path: string, method = 'GET', body?: unknown) {
  return fetch(base + path, { method, headers: {
    authorization: 'Bearer ' + token, 'content-type': 'application/json',
  }, body: body === undefined ? undefined : JSON.stringify(body) });
}
async function rpc(token: string, method: string, params = {}) {
  const res = await http(token, '', 'POST', { jsonrpc: '2.0', id: 1, method, params });
  return res.json() as Promise<{ result?: { protocolVersion?: string; tools?: {name:string}[] }; error?: {code:number} }>;
}
async function names(token: string) {
  const result = await rpc(token, 'tools/list');
  return result.result?.tools?.map(t => t.name).sort();
}
async function allow(body: Record<string, unknown> = {}) {
  const { policy } = await (await http(manager, '/admin')).json();
  const response = await http(manager, '/admin/policy', 'PUT', {
    ...policy, userIds: [userId], allowedTools: tools, ...body,
  });
  expect(response.status).toBe(200);
}
async function create(body: Record<string, unknown> = {}) {
  const res = await http(session, '/keys', 'POST', { ...keyRequest, ...body });
  expect(res.status).toBe(201);
  return res.json() as Promise<{ id:number; token:string; allowedTools:string[] }>;
}

beforeAll(async () => {
  acc = await insert('INSERT INTO accounts(name) VALUES($1)', [mark]);
  const user = (role: string) => insert(
    "INSERT INTO users(account_id, login, name, role, kind) VALUES ($1,$2,$2,$3,'staff')", [acc, mark+role, role]);
  userId = await user('member');
  adminId = await user('admin');
  teamId = await insert('INSERT INTO teams(account_id,name) VALUES($1,$2)', [acc,mark]);
  session = await createSession(acc, userId);
  manager = await createSession(acc, adminId);
  const app = express();
  app.use(express.json(), attachSession);
  app.use('/api', mcpRouter);
  const handle: ErrorRequestHandler = (err, _req, res, _next) => {
    res.status(err.status || (err.name==='ZodError' ? 400 : 500)).json({ error: err.message });
  };
  app.use(handle);
  await new Promise<void>(resolve => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      base = 'http://127.0.0.1:' + (typeof addr === 'object' && addr ? addr.port : 0) + '/api/mcp';
      resolve();
    });
  });
}, SLOW.timeout);

beforeEach(async () => {
  await bypassQuery('DELETE FROM mcp_access_policy WHERE account_id=$1', [acc]);
  await bypassQuery('DELETE FROM team_members WHERE team_id=$1', [teamId]);
  await bypassQuery('DELETE FROM mcp_action_log WHERE account_id=$1', [acc]);
  await bypassQuery('DELETE FROM api_keys WHERE account_id=$1', [acc]);
});
afterAll(async () => {
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  if (!acc) return;
  await bypassQuery('DELETE FROM sessions WHERE account_id=$1', [acc]);
  await bypassQuery('DELETE FROM users WHERE account_id=$1', [acc]);
  await bypassQuery('DELETE FROM accounts WHERE id=$1', [acc]);
}, SLOW.timeout);

describe('Личный MCP от браузерной сессии до инструмента', () => {
  it('дополнительная роль не позволяет администратору обойти режим, журнал и потолок ключа', SLOW, async () => {
    const restricted = await insert("INSERT INTO users(account_id,login,name,role,kind) VALUES($1,$2,$2,'admin','staff')", [acc,mark+'limited']);
    const token = await createSession(acc, restricted);
    const role = await insert("INSERT INTO permission_roles(account_id,key,name) VALUES($1,'limited','limited')", [acc]);
    const elevated = { ...keyRequest, roleLimit:'admin' };
    const key = await (await http(token, '/keys', 'POST', elevated)).json();
    expect(await names(key.token)).toEqual(['my_tasks']);
    await bypassQuery('UPDATE users SET permission_role_id=$1 WHERE id=$2', [role,restricted]);
    expect((await http(token,'/admin')).status).toBe(403);
    expect((await http(token,'/action-log?userId='+adminId)).status).toBe(403);
    expect((await rpc(key.token,'tools/list')).error?.code).toBe(-32000);
    await allow({userIds:[restricted]});
    expect((await http(token, '/keys','POST',elevated)).status).toBe(403);
    expect((await http(token,'/keys','POST',keyRequest)).status).toBe(201);
    await allow({mode:'off'});
    expect((await rpc(key.token,'tools/list')).error?.code).toBe(-32000);
  });

  it('требует допуск при выдаче и не позволяет выбрать роль администратора или чужой инструмент', SLOW, async () => {
    expect((await http('', '/keys', 'POST', keyRequest)).status).toBe(401);
    expect(await (await http(session, '/key-tools')).json()).toEqual([]);
    expect((await http(session, '/keys', 'POST', keyRequest)).status).toBe(403);
    await allow({allowedTools:['my_tasks','mail_get_message','add_comment']});
    expect((await http(session, '/keys', 'POST', {...keyRequest,roleLimit:'admin'})).status).toBe(403);
    expect((await http(session, '/keys', 'POST', {...keyRequest,allowedTools:['set_status']})).status).toBe(403);
    const key = await create({allowedTools:undefined});
    expect(key.allowedTools).toEqual(['my_tasks']);
    expect((await http(session, '/keys/'+key.id, 'PATCH', {allowedTools:['my_tasks','update_record']})).status).toBe(403);
    expect(await names(key.token)).toEqual(['my_tasks']);
    expect(await (await http(session,'/keys')).text()).not.toContain(key.token);
    expect((await http(key.token,'/keys')).status).toBe(401);
  });
  it('учитывает вступление и выход из отдела, личный запрет и отзыв даже после блокировки', SLOW, async () => {
    await allow({userIds:[],teamIds:[teamId]});
    expect((await http(session,'/keys','POST',keyRequest)).status).toBe(403);
    await bypassQuery('INSERT INTO team_members(team_id,user_id) VALUES($1,$2)', [teamId,userId]);
    const key = await create();
    expect(await names(key.token)).toEqual(['my_tasks']);
    await bypassQuery('DELETE FROM team_members WHERE team_id=$1', [teamId]);
    expect((await rpc(key.token,'tools/list')).error?.code).toBe(-32000);
    await allow({mode:'all',userIds:[],deniedUserIds:[userId]});
    expect((await http(session,'/keys/'+key.id+'/extend','POST',{ttlDays:30})).status).toBe(403);
    expect((await http(session,'/keys/'+key.id,'PATCH',{allowedTools:['my_tasks']})).status).toBe(403);
    expect((await http(session,'/keys/'+key.id,'DELETE')).status).toBe(200);
    await allow({deniedUserIds:[]});
    expect((await rpc(key.token,'tools/list')).error?.code).toBe(-32000);
  });
  it('применяет запреты источников к каталогу, прямым вызовам, старым и новым ключам', SLOW, async () => {
    await allow();
    const key = await create({allowedTools:tools});
    const old = 'legacy-' + mark;
    await bypassQuery('INSERT INTO api_keys(account_id,user_id,name,token_hash) VALUES ($1,$2,$3,$4)',
      [acc,userId,'legacy',createHash('sha256').update(old).digest('hex')]);
    expect(await names(old)).not.toContain('mail_get_message');
    expect(await names(key.token)).toContain('mail_get_message');
    await allow({blockedCategories:['commercial','mail']});
    const catalog = await (await http(session, '/key-tools')).json();
    expect(catalog.map((t:{name:string})=>t.name).sort()).toEqual(['list_users','my_tasks']);
    for (const token of [key.token,old]) {
      expect(await names(token)).toEqual(['list_users','my_tasks']);
      expect((await rpc(token,'tools/call',{name:'get_record',arguments:{id:123}})).error?.code).toBe(-32000);
    }
    await allow({allowedTools:[]});
    expect((await rpc(key.token,'initialize')).error?.code).toBe(-32000);
    expect((await http(session,'/keys','POST',keyRequest)).status).toBe(403);
  });
  it('поддерживает подключение по HTTP, ограничивает личный журнал и немедленно отзывает ключ', SLOW, async () => {
    await allow();
    const key = await create({allowedTools:['list_users']});
    const init = await rpc(key.token,'initialize',{protocolVersion:'2025-03-26'});
    expect(init.result?.protocolVersion).toBe('2025-03-26');
    expect((await http(key.token,'','POST',{jsonrpc:'2.0',method:'notifications/initialized'})).status).toBe(202);
    expect((await http(key.token,'')).status).toBe(405);
    expect((await rpc(key.token,'ping')).result).toEqual({});
    expect((await rpc(key.token,'tools/call',{name:'list_users',arguments:{}})).error).toBeUndefined();
    await rpc(key.token,'tools/call',{name:'set_status',arguments:{}});
    const log = await (await http(session,'/action-log?mine=true&limit=1')).json();
    expect(log.items).toMatchObject([{userId,apiKeyId:key.id,status:'error'}]);
    const next = await (await http(session,'/action-log?mine=true&limit=1&beforeId='+log.items[0].id)).json();
    expect(next.items).toMatchObject([{userId,apiKeyId:key.id,status:'ok'}]);
    expect((await http(session,'/action-log?userId='+adminId)).status).toBe(403);
    expect((await (await http(manager,'/action-log?mine=true&userId='+userId)).json()).items).toEqual([]);
    expect((await (await http(manager,'/action-log')).json()).items).toHaveLength(2);
    expect((await http(manager,'/admin/keys/'+key.id,'DELETE')).status).toBe(200);
    expect((await rpc(key.token,'tools/list')).error?.code).toBe(-32000);
  });
});
