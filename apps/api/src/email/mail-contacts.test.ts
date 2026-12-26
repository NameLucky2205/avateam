import { beforeEach,describe,expect,it,vi } from 'vitest';

const state = vi.hoisted(() => ({
  rows:[] as { id:number;name:string;email:string;viewer?:number }[],
  canCreate:true, emailEditable:true, create:vi.fn(),
}));
vi.mock('../db.js',() => ({ pool:{ query:async (_sql:string,params:unknown[]) => ({
  rows:state.rows.filter(r => r.email===params[1] && (r.viewer==null || r.viewer===params[2])),
}) } }));
vi.mock('../metamodel.js',() => ({ accountId:async () => 1 }));
vi.mock('../permissions.js',() => ({ can:async () => state.canCreate,
  getFieldPermissions:async () => [{fieldKey:'email',role:'member',canView:state.emailEditable,canEdit:state.emailEditable}],
}));
vi.mock('../records.js',() => ({ createRecord:state.create }));
vi.mock('./contact-visibility.js',() => ({ contactReaderOf:async (viewer:unknown) => viewer,
  contactAddressScopeSql:(viewer:{userId:number},params:unknown[]) => {
  params.push(viewer.userId);return '';
} }));
import { contactFromAddress,contactsByAddress } from './mail-contacts.js';
const viewer={ userId:1,role:'member' };
const input={ email:'Person@Example.test ',name:'Исправленное имя' };

beforeEach(() => { state.rows=[];state.canCreate=true;state.emailEditable=true;state.create.mockReset(); });

describe('контакт из почтового адреса',() => {
  it('возвращает существующий общий контакт другого сотрудника без создания дубля',async () => {
    state.rows=[{ id:7,name:'Общий контакт',email:'person@example.test' }];
    expect(await contactFromAddress(viewer,input)).toMatchObject({ created:false,contacts:[{ id:7 }] });
    expect(state.create).not.toHaveBeenCalled();
  });
  it('два одновременных добавления общего контакта создают одну запись',async () => {
    state.create.mockImplementation(async (record:{title:string;data:{email:string}}) => {
      await Promise.resolve();
      state.rows.push({ id:8,name:record.title,email:record.data.email });
      return { id:8,title:record.title };
    });
    const results=await Promise.all([contactFromAddress(viewer,input),contactFromAddress({ ...viewer,userId:2 },input)]);
    expect(results.map(r => r.created)).toEqual([true,false]);
    expect(state.create).toHaveBeenCalledTimes(1);
    expect(state.create).toHaveBeenCalledWith({ objectTypeKey:'contact',title:input.name,data:{ email:'person@example.test' },assigneeIds:[] },1);
  });
  it('повтор после ошибки создания не зависает на блокировке',async () => {
    state.create.mockRejectedValueOnce(new Error('Поле обязательно')).mockResolvedValueOnce({ id:9,title:input.name });
    await expect(contactFromAddress(viewer,input)).rejects.toThrow('Поле обязательно');
    expect(await contactFromAddress(viewer,input)).toMatchObject({ created:true });
  });
  it('не выдаёт результат предыдущего сотрудника при ожидании того же адреса',async () => {
    state.create.mockImplementation(async (record:{title:string;data:{email:string}},author:number) => {
      const id=10+author;
      state.rows.push({ id,name:record.title,email:record.data.email,viewer:author });
      return { id,title:record.title };
    });
    const [a,b]=await Promise.all([contactFromAddress(viewer,input),contactFromAddress({ ...viewer,userId:2 },input)]);
    expect(a.contacts[0]?.id).toBe(11);
    expect(b.contacts[0]?.id).toBe(12);
  });
  it('без права создания отдаёт доступный контакт, а неизвестный адрес отклоняет',async () => {
    state.canCreate=false;
    expect(await contactsByAddress(viewer,input.email)).toEqual({ contacts:[],canCreate:false });
    await expect(contactFromAddress(viewer,input)).rejects.toMatchObject({ status:403 });
    expect(state.create).not.toHaveBeenCalled();
  });
  it('запрещённое для правки поле email не обходит через почтовую форму',async () => {
    state.emailEditable=false;
    expect((await contactsByAddress(viewer,input.email)).canCreate).toBe(false);
    await expect(contactFromAddress(viewer,input)).rejects.toMatchObject({status:403});
    expect(state.create).not.toHaveBeenCalled();
  });
});
