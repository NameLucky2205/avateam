import { createHash } from 'node:crypto';
import type { Server } from 'node:http';
import express from 'express';
import { afterAll,beforeAll,describe,expect,it } from 'vitest';
import { pool,runWithAccount } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { createApiKey,extendApiKey } from '../src/mcp/keys.js';
import { mcpRouter } from '../src/mcp/routes.js';
import { assertMayChangeTask,createRecord,updateRecord } from '../src/records.js';
import { runWithActingRole } from '../src/auth/acting-role.js';
import { TEST_DUE_AT } from './task-fixture.js';

// Интеграционный тест — только CI. Меняем только синтетические ключи,
// пользователей и отдельный тип; настоящие настройки полей не затрагиваем.
const SLOW={timeout:60000};
const MARK=`MCPROLE${Date.now()}`;
const TYPE=MARK.toLowerCase();
let acc:number,actor:number,other:number,type:number,own:number,foreign:number,task:number;
let keyId:number,token:string,readToken:string,legacy:string,server:Server,base:string;
interface Reply {
  error?: {code:number;message:string};
  result?: {tools?:{name:string}[];structuredContent?:Record<string,unknown>};
}
const hash=(value:string) => createHash('sha256').update(value).digest('hex');
async function rpc(key:string,method:string,args?:unknown,name?:string):Promise<Reply> {
  const res=await fetch(base+'/api/mcp',{
    method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+key},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method,params:name?{name,arguments:args}:args}),
  });
  expect(res.status).toBe(200);return res.json() as Promise<Reply>;
}
const call=(key:string,name:string,args:unknown) => rpc(key,'tools/call',args,name);
const data=(reply:Reply) => reply.result?.structuredContent?.data as Record<string,unknown>|undefined;

beforeAll(async () => {
  acc=await accountId();
  const user=async (suffix:string,role:string) => Number((await pool.query(`INSERT INTO users(account_id,login,name,role,kind)
    VALUES($1,$2,$2,$3,'staff') RETURNING id`,[acc,MARK+suffix,role])).rows[0].id);
  actor=await user('actor','admin');other=await user('other','member');
  await pool.query(`INSERT INTO team_members(team_id,user_id) SELECT t.id,u FROM teams t
    CROSS JOIN unnest($2::bigint[]) u WHERE t.account_id=$1 AND t.is_default ON CONFLICT DO NOTHING`,[acc,[actor,other]]);
  type=Number((await pool.query("INSERT INTO object_types(account_id,key,name,base) VALUES($1,$2,$2,'contact') RETURNING id",[acc,TYPE])).rows[0].id);
  await pool.query(`INSERT INTO fields(account_id,object_type_id,key,name,type) VALUES
    ($1,$2,'secret','Скрытое поле','text'),($1,$2,'note','Обычное поле','text')`,[acc,type]);
  await pool.query(`INSERT INTO field_permissions(account_id,object_type_id,field_key,role,can_view,can_edit)
    VALUES($1,$2,'secret','member',false,false)`,[acc,type]);
  await pool.query(`INSERT INTO object_permissions(account_id,object_type_id,role,can_view,can_create,can_edit,can_delete,row_scope)
    VALUES($1,$2,'member',true,true,true,false,'own')`,[acc,type]);
  const record=async (author:number,suffix:string) => Number((await pool.query(`INSERT INTO records(account_id,object_type_id,title,author_id,data)
    VALUES($1,$2,$3,$4,'{"secret":"fixture-secret","note":"before"}') RETURNING id`,[acc,type,MARK+suffix,author])).rows[0].id);
  own=await record(actor,'own');foreign=await record(other,'foreign');
  task=Number((await createRecord({objectTypeKey:'task',title:MARK+'task',data:{},assigneeIds:[other],dueAt:TEST_DUE_AT},other)).id);
  const key=await createApiKey({userId:actor,role:'admin',isStaff:true},MARK,acc,{},
    {roleLimit:'member',allowedTools:['get_record','update_record','create_record']});
  keyId=key.id;token=key.token;legacy='mcp_'+MARK+'_legacy';
  readToken=(await createApiKey({userId:actor,role:'admin',isStaff:true},MARK+'readonly',acc)).token;
  await pool.query(`INSERT INTO api_keys(account_id,user_id,name,token_hash) VALUES($1,$2,$3,$4)`,[acc,actor,MARK+'legacy',hash(legacy)]);
  const app=express();app.use(express.json());app.use('/api',mcpRouter);
  await new Promise<void>(resolve => {server=app.listen(0,() => {
    const addr=server.address();base=`http://127.0.0.1:${typeof addr==='object'&&addr?addr.port:0}`;resolve();
  });});
},SLOW.timeout);

afterAll(async () => {
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  if (!actor) return;
  await pool.query('DELETE FROM api_keys WHERE account_id=$1 AND user_id=ANY($2::bigint[])',[acc,[actor,other]]);
  await pool.query('DELETE FROM records WHERE account_id=$1 AND title LIKE $2',[acc,MARK+'%']);
  await pool.query('DELETE FROM field_permissions WHERE object_type_id=$1',[type]);
  await pool.query('DELETE FROM object_permissions WHERE object_type_id=$1',[type]);
  await pool.query('DELETE FROM object_types WHERE id=$1',[type]);
  await pool.query('UPDATE domain_events SET actor_id=NULL WHERE account_id=$1 AND actor_id=ANY($2::bigint[])',[acc,[actor,other]]);
  await pool.query('DELETE FROM notifications WHERE user_id=ANY($1::bigint[])',[[actor,other]]);
  await pool.query('DELETE FROM users WHERE account_id=$1 AND id=ANY($2::bigint[])',[acc,[actor,other]]);
},SLOW.timeout);

describe('MCP-ключ с ограничением роли и инструментов (#63)',() => {
  it('показывает только разрешённые инструменты и отклоняет прямой вызов другого',SLOW,async () => {
    const list=await rpc(token,'tools/list');
    expect(list.result?.tools?.map(t => t.name).sort()).toEqual(['create_record','get_record','update_record']);
    expect((await call(token,'list_users',{})).error).toMatchObject({code:-32000});
    expect((await call(readToken,'create_record',{objectTypeKey:TYPE,title:MARK+'blocked',data:{note:'must-not-create'}})).error).toMatchObject({code:-32000});
    expect((await pool.query('SELECT id FROM records WHERE title=$1',[MARK+'blocked'])).rows).toHaveLength(0);
  });
  it('скрывает поля и чужие записи даже у ключа администратора',SLOW,async () => {
    const restricted=await call(token,'get_record',{id:own});
    expect(restricted.error).toBeUndefined();expect(data(restricted)?.note).toBe('before');
    expect(data(restricted)?.secret).toBeUndefined();
    expect((await call(token,'get_record',{id:foreign})).error).toBeDefined();
    expect(data(await call(legacy,'get_record',{id:own}))?.secret).toBe('fixture-secret');
  });
  it('допускает обычную правку, но не запись скрытого поля и не его утечку в ответе',SLOW,async () => {
    const changed=await call(token,'update_record',{id:own,patch:{data:{note:'allowed'}}});
    expect(changed.error).toBeUndefined();expect(data(changed)?.note).toBe('allowed');expect(data(changed)?.secret).toBeUndefined();
    expect((await call(token,'update_record',{id:own,patch:{data:{secret:'forbidden'}}})).error).toMatchObject({code:-32000});
    expect((await pool.query("SELECT data->>'secret' AS secret FROM records WHERE id=$1",[own])).rows[0].secret).toBe('fixture-secret');
    expect((await call(token,'create_record',{objectTypeKey:TYPE,title:MARK+'rejected',data:{secret:'forbidden'}})).error).toMatchObject({code:-32000});
  });
  it('ограничивает и проверки по actorId; параллельный обычный вызов сохраняет права',SLOW,async () => {
    await expect(runWithActingRole({userId:actor,role:'member'},() => assertMayChangeTask(task,actor))).rejects.toMatchObject({status:403});
    await expect(assertMayChangeTask(task,actor)).resolves.toBeUndefined();
    const [limited]=await Promise.all([
      call(token,'update_record',{id:own,patch:{data:{secret:'forbidden'}}}),
      runWithAccount(acc,() => updateRecord(own,{data:{secret:'ordinary-admin'}},actor)),
    ]);
    expect(limited.error).toMatchObject({code:-32000});
    expect((await pool.query("SELECT data->>'secret' AS secret FROM records WHERE id=$1",[own])).rows[0].secret).toBe('ordinary-admin');
  });
  it('продление сохраняет политику, а старый ключ остаётся с NULL-политикой',SLOW,async () => {
    const renewed=await extendApiKey(acc,actor,keyId,{ttlDays:30});
    expect(renewed.roleLimit).toBe('member');expect(renewed.allowedTools).toEqual(['get_record','update_record','create_record']);
    const old=(await pool.query('SELECT role_limit,allowed_tools FROM api_keys WHERE token_hash=$1',[hash(legacy)])).rows[0];
    expect(old).toEqual({role_limit:null,allowed_tools:null});
    expect((await rpc(legacy,'tools/list')).result?.tools?.some(t => t.name==='set_status')).toBe(true);
  });
  it('новые выборки доступны ключу чтения и не расширяют выданный список',SLOW,async () => {
    const list=await rpc(readToken,'tools/list');
    expect(list.result?.tools?.map(tool => tool.name)).toEqual(expect.arrayContaining(['list_record_deadlines','get_deal_funnel']));
    for (const name of ['list_record_deadlines','get_deal_funnel']) {
      expect((await call(token,name,{})).error).toMatchObject({code:-32000});
    }
    expect((await call(readToken,'get_deal_funnel',{})).result?.structuredContent?.byStatus).toEqual(expect.any(Array));
  });
  it('меняет и очищает даты с записью в ленте; выборки не раскрывают чужой срок',SLOW,async () => {
    const startAt='2020-01-01T10:00:00.000Z';
    const dueAt='2020-01-02T10:00:00.000Z';
    expect((await call(token,'update_record',{id:own,patch:{startAt,dueAt}})).result?.structuredContent)
      .toMatchObject({startAt,dueAt});
    expect((await call(token,'update_record',{id:foreign,patch:{dueAt}})).error).toBeDefined();
    expect((await call(legacy,'update_record',{id:foreign,patch:{dueAt}})).error).toBeUndefined();
    const deadlineArgs={mode:'overdue',objectTypeKey:TYPE};
    expect((await call(readToken,'list_record_deadlines',deadlineArgs)).result?.structuredContent)
      .toMatchObject({meta:{total:1},data:[{id:own,dueAt,dueAtLocal:expect.any(String)}]});
    expect((await call(legacy,'list_record_deadlines',deadlineArgs)).result?.structuredContent)
      .toMatchObject({meta:{total:2}});
    const rangeArgs={objectTypeKey:TYPE,dueFrom:dueAt,dueBefore:'2020-01-03T00:00:00.000Z'};
    const ranged=(await call(readToken,'list_records',rangeArgs)).result?.structuredContent?.result;
    expect(ranged).toMatchObject([{id:own}]);
    expect(ranged).not.toHaveProperty('0.data.secret');
    expect((await call(readToken,'list_records',{...rangeArgs,dueFrom:'2020-01-01T00:00:00.000Z',dueBefore:dueAt}))
      .result?.structuredContent?.result).toEqual([]);
    expect((await call(token,'update_record',{id:own,patch:{startAt:null,dueAt:null}})).result?.structuredContent)
      .toMatchObject({startAt:null,dueAt:null});
    const actions=(await pool.query(`SELECT author_id, payload FROM record_actions
      WHERE record_id=$1 AND type='field_change' ORDER BY id DESC LIMIT 2`,[own])).rows;
    expect(actions).toMatchObject([
      {author_id:actor,payload:{changes:expect.arrayContaining([
        expect.objectContaining({key:'dueAt',old:dueAt,new:null}), expect.objectContaining({key:'startAt',old:startAt,new:null}),
      ])}},
      {author_id:actor,payload:{changes:expect.arrayContaining([
        expect.objectContaining({key:'dueAt',old:null,new:dueAt}), expect.objectContaining({key:'startAt',old:null,new:startAt}),
      ])}},
    ]);
  });
});
