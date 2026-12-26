import { beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
vi.mock('../auth', async () => {
  const { ref }=await import('vue');
  return { currentUser:ref({ id:11,role:'admin',isStaff:true }),token:ref('a') };
});
const mock=vi.hoisted(() => ({ req:vi.fn() }));
vi.mock('../http', () => ({ req:mock.req }));
import { currentUser,token } from '../auth';
import { mirrorApi,useMailboxMirrors } from './mailbox-mirrors';
const box={ id:4,sourceId:71,email:'owner@example.test',owner:'Владелец',enabled:true,lastSyncAt:null };
beforeEach(() => {
  mock.req.mockReset(); currentUser.value={ id:11,login:'a',name:'Admin',role:'admin',isStaff:true };token.value='a';
});
describe('Просмотр ящиков и смена учётки', () => {
  it('member не загружает список и не выбирает сохранённый просмотр', async () => {
    currentUser.value!.role='member'; const s=useMailboxMirrors();
    await s.load(); s.select(4);
    expect(s.allowed.value).toBe(false); expect(s.activeId.value).toBeNull(); expect(mock.req).not.toHaveBeenCalled();
  });
  it('смена учётки очищает список, выбор и запоздалый ответ старой учётки', async () => {
    let finish!: (x: unknown) => void;
    mock.req.mockImplementation(() => new Promise(r => { finish=r; }));
    const s=useMailboxMirrors(); const load=s.load(); token.value='b'; finish([box]); await load;
    expect(s.items.value).toEqual([]);expect(s.activeId.value).toBeNull();expect(s.loading.value).toBe(false);
  });
  it('снятие роли сразу закрывает выбранный просмотр', async () => {
    mock.req.mockResolvedValue([box]); const s=useMailboxMirrors();await s.load();s.select(4);
    expect(s.activeId.value).toBe(4);currentUser.value!.role='member';await nextTick();
    expect(s.activeId.value).toBeNull();expect(s.items.value).toEqual([]);
  });
  it('личная отметка никогда не вызывает обычный endpoint письма', async () => {
    mock.req.mockResolvedValue({ ok:true });await mirrorApi.read(4,51,true);
    expect(mock.req.mock.calls[0]![0]).toBe('/api/mail/mirrors/4/messages/51/read');
    expect(mock.req.mock.calls[0]![1]).toMatchObject({ method:'PUT',body:'{"read":true}' });
  });
});
