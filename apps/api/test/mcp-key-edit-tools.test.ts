import { testMemberMcpAccess } from './helpers/mcp-policy.js';
import { createHash } from 'node:crypto';
import type { Server } from 'node:http';
import express from 'express';
import { afterAll,beforeAll,describe,expect,it } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { createApiKey } from '../src/mcp/keys.js';
import { mcpRouter } from '../src/mcp/routes.js';

// Живой тест правки инструментов выданного MCP-ключа: PATCH /api/mcp/keys/:id.
// Только синтетические пользователи и ключи; всё удаляется в afterAll.
// Сессию имитирует заголовок x-test-user (как req.auth в ai-chat-history-routes.test.ts);
// MCP-вызовы идут настоящим Bearer-токеном ключа.
const SLOW={timeout:60000};
const MARK=`MCPEDIT${Date.now()}`;
let acc:number,actor:number,other:number,server:Server,base:string;
let ownId:number,ownToken:string,foreignId:number,legacyId:number;
const legacyToken='mcp_'+MARK+'_legacy';
const hash=(value:string) => createHash('sha256').update(value).digest('hex');
interface Reply { error?: {code:number;message:string}; result?: {tools?:{name:string}[]} }

async function patchKey(id:number,body:unknown,userId=actor):Promise<{status:number;body:Record<string,unknown>}> {
  const res=await fetch(`${base}/api/mcp/keys/${id}`,{
    method:'PATCH',headers:{'content-type':'application/json','x-test-user':String(userId)},body:JSON.stringify(body),
  });
  return {status:res.status,body:await res.json() as Record<string,unknown>};
}
async function rpc(key:string,method:string,params?:unknown):Promise<Reply> {
  const res=await fetch(base+'/api/mcp',{
    method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+key},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method,params}),
  });
  return res.json() as Promise<Reply>;
}
async function storedKey(id:number):Promise<{allowed_tools:string[]|null;token_hash:string;role_limit:string|null}> {
  return (await pool.query('SELECT allowed_tools,token_hash,role_limit FROM api_keys WHERE id=$1',[id])).rows[0];
}
async function auditOf(id:number):Promise<{actor_id:number;before_value:unknown;after_value:unknown}[]> {
  return (await pool.query(`SELECT actor_id,before_value,after_value FROM permission_audit
    WHERE account_id=$1 AND event='mcp_key_tools' AND target=$2 ORDER BY id`,[acc,'api-key:'+id])).rows;
}

beforeAll(async () => {
  acc=await accountId();
  const user=async (suffix:string,role:string) => Number((await pool.query(`INSERT INTO users(account_id,login,name,role,kind)
    VALUES($1,$2,$2,$3,'staff') RETURNING id`,[acc,MARK+suffix,role])).rows[0].id);
  actor=await user('actor','admin');other=await user('other','member');
  await testMemberMcpAccess(acc, other, true);
  const own=await createApiKey({userId:actor,role:'admin',isStaff:true},MARK+'own',acc,{},
    {roleLimit:'member',allowedTools:['get_record','list_users']});
  ownId=own.id;ownToken=own.token;
  foreignId=(await createApiKey({userId:other,role:'member',isStaff:true},MARK+'foreign',acc,{},{allowedTools:['get_record']})).id;
  legacyId=Number((await pool.query(`INSERT INTO api_keys(account_id,user_id,name,token_hash) VALUES($1,$2,$3,$4) RETURNING id`,
    [acc,actor,MARK+'legacy',hash(legacyToken)])).rows[0].id);
  const users=new Map([[actor,'admin'],[other,'member']]);
  const app=express();app.use(express.json());
  app.use((req,_res,next) => {
    const id=Number(req.headers['x-test-user']);
    if (users.has(id)) req.auth={sessionId:0,userId:id,accountId:acc,role:users.get(id),login:'tester',name:'tester',isStaff:true} as never;
    next();
  });
  app.use('/api',mcpRouter);
  app.use((err:{status?:number;name?:string;message?:string},_req:express.Request,res:express.Response,_next:express.NextFunction) => {
    res.status(err?.status ?? (err?.name==='ZodError' ? 400 : 500)).json({error:err?.message ?? 'Внутренняя ошибка'});
  });
  await new Promise<void>(resolve => {server=app.listen(0,() => {
    const addr=server.address();base=`http://127.0.0.1:${typeof addr==='object'&&addr?addr.port:0}`;resolve();
  });});
},SLOW.timeout);

afterAll(async () => {
  await testMemberMcpAccess(acc, other, false);
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  if (!actor) return;
  const targets=[ownId,foreignId,legacyId].filter(Boolean).map(id => 'api-key:'+id);
  await pool.query(`DELETE FROM permission_audit WHERE account_id=$1 AND event='mcp_key_tools' AND target=ANY($2::text[])`,[acc,targets]);
  await pool.query('DELETE FROM api_keys WHERE account_id=$1 AND user_id=ANY($2::bigint[])',[acc,[actor,other]]);
  await pool.query('DELETE FROM users WHERE account_id=$1 AND id=ANY($2::bigint[])',[acc,[actor,other]]);
},SLOW.timeout);

describe('правка инструментов выданного MCP-ключа',() => {
  it('меняет список без смены токена и роли; MCP сразу видит новый список',SLOW,async () => {
    const before=await storedKey(ownId);
    const res=await patchKey(ownId,{allowedTools:['get_record','list_boards','get_record']});
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({id:ownId,roleLimit:'member',allowedTools:['get_record','list_boards']});
    expect(res.body).not.toHaveProperty('token');
    const after=await storedKey(ownId);
    expect(after).toEqual({...before,allowed_tools:['get_record','list_boards']});
    expect((await rpc(ownToken,'tools/list')).result?.tools?.map(t => t.name).sort()).toEqual(['get_record','list_boards']);
    expect((await rpc(ownToken,'tools/call',{name:'list_users',arguments:{}})).error).toMatchObject({code:-32000});
  });
  it('пишет правку в permission_audit с автором и без секретов',SLOW,async () => {
    const rows=await auditOf(ownId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual({actor_id:actor,before_value:{allowedTools:['get_record','list_users']},
      after_value:{allowedTools:['get_record','list_boards']}});
    expect(JSON.stringify(rows)).not.toContain('mcp_');
  });
  it('неизвестный инструмент и пустой список → 400, ключ не меняется',SLOW,async () => {
    expect((await patchKey(ownId,{allowedTools:['get_record','future_tool']})).status).toBe(400);
    expect((await patchKey(ownId,{allowedTools:[]})).status).toBe(400);
    expect((await patchKey(ownId,{})).status).toBe(400);
    expect((await storedKey(ownId)).allowed_tools).toEqual(['get_record','list_boards']);
    expect(await auditOf(ownId)).toHaveLength(1);
  });
  it('чужой ключ → 404, ключ не меняется и аудита нет',SLOW,async () => {
    const res=await patchKey(foreignId,{allowedTools:['list_boards']});
    expect(res.status).toBe(404);
    expect((await storedKey(foreignId)).allowed_tools).toEqual(['get_record']);
    expect(await auditOf(foreignId)).toHaveLength(0);
    expect((await patchKey(ownId,{allowedTools:['list_boards']},0)).status).toBe(401);
  });
  it('старый ключ с NULL переходит на явный список',SLOW,async () => {
    expect((await rpc(legacyToken,'tools/list')).result?.tools?.some(t => t.name==='set_status')).toBe(true);
    const res=await patchKey(legacyId,{allowedTools:['get_record']});
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({roleLimit:null,allowedTools:['get_record']});
    expect((await rpc(legacyToken,'tools/list')).result?.tools?.map(t => t.name)).toEqual(['get_record']);
    expect((await auditOf(legacyId))[0]).toMatchObject({before_value:{allowedTools:null},after_value:{allowedTools:['get_record']}});
  });
});
