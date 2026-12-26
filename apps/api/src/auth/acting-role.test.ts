import { describe,expect,it } from 'vitest';
import { actingRole,lowerRole,runWithActingRole } from './acting-role.js';

describe('потолок роли запроса',() => {
  it('никогда не повышает роль учётной записи',() => {
    expect(lowerRole('owner','admin')).toBe('admin');
    expect(lowerRole('admin','member')).toBe('member');
    expect(lowerRole('member','admin')).toBe('member');
  });
  it('ограничивает только своего актора и сохраняет внутренний системный вызов',() => {
    runWithActingRole({userId:7,role:'member'},() => {
      expect(actingRole(7,'owner')).toBe('member');
      expect(actingRole(8,'admin')).toBe('admin');
      expect(actingRole(null,'owner')).toBe('owner');
      expect(runWithActingRole({userId:7,role:'admin'},() => actingRole(7,'owner'))).toBe('member');
    });
    expect(actingRole(7,'owner')).toBe('owner');
  });
  it('параллельный обычный запрос того же пользователя не наследует потолок MCP',async () => {
    let release!:() => void;
    const gate=new Promise<void>(resolve => {release=resolve;});
    const restricted=runWithActingRole({userId:7,role:'member'},async () => {
      await gate;return actingRole(7,'admin');
    });
    const normal=await Promise.resolve().then(() => actingRole(7,'admin'));
    release();
    expect(normal).toBe('admin');expect(await restricted).toBe('member');
  });
  it('исключение не оставляет ограничения следующему запросу',() => {
    expect(() => runWithActingRole({userId:7,role:'member'},() => {throw new Error('fail');})).toThrow('fail');
    expect(actingRole(7,'admin')).toBe('admin');
  });
});
