import { beforeEach,describe,expect,it,vi } from 'vitest';
import type { Request } from 'express';
const state=vi.hoisted(() => ({row:{} as Record<string,unknown>,query:vi.fn()}));
vi.mock('../db.js',() => ({bypassQuery:state.query}));
vi.mock('./access-gate.js', () => ({ effectiveKeyTools: async (_acc:number, _user:number, names:string[] | null) => names ?? ['get_record'] }));
import { authenticateApiKey } from './auth.js';
const req={headers:{authorization:'Bearer synthetic-test-key'}} as Request;
beforeEach(() => {
  state.row={id:1,userId:7,accountId:1,role:'admin',status:'active',isStaff:true,expiresAt:new Date(Date.now()+86400000),roleLimit:null,allowedTools:null};
  state.query.mockReset().mockImplementation(async (sql:string) => ({rows:sql.startsWith('SELECT') ? [state.row] : []}));
});
describe('роль и инструменты аутентифицированного ключа',() => {
  it('старый ключ сохраняет роль и получает перечень после проверки политики',async () => {
    expect(await authenticateApiKey(req)).toMatchObject({ok:true,auth:{viewer:{role:'admin'},allowedTools:['get_record']}});
  });
  it('ключ администратора может работать как участник с явным списком',async () => {
    state.row.roleLimit='member';state.row.allowedTools=['get_record'];
    expect(await authenticateApiKey(req)).toMatchObject({ok:true,auth:{viewer:{role:'member'},allowedTools:['get_record']}});
  });
  it('понижение роли владельца ограничивает даже ключ с административным потолком',async () => {
    state.row.role='member';state.row.roleLimit='admin';state.row.allowedTools=[];
    expect(await authenticateApiKey(req)).toMatchObject({ok:true,auth:{viewer:{role:'member'},allowedTools:[]}});
  });
  it.each([{role:'unknown'},{roleLimit:'owner'},{allowedTools:'*'},{allowedTools:[{}]}])('повреждённая политика закрывает доступ: %j',async patch => {
    Object.assign(state.row,patch);
    expect(await authenticateApiKey(req)).toEqual({ok:false,reason:'invalid'});
    expect(state.query).toHaveBeenCalledTimes(1);
  });
});
