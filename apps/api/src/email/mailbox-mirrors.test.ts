import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';
const db=vi.hoisted(() => ({ query:vi.fn() }));
vi.mock('../db.js', () => ({
  // Фикстура активного администратора без профиля. Доменные SQL/аудит ниже
  // по-прежнему проверяются исходным mock; матрица отказов — в access.test.
  pool: { query: async (sql: string, params?: unknown[]) => {
    if (sql.includes('u.permission_role_id')) return { rows: [{ roleId: null, active: null, status: 'active' }] };
    if (sql.startsWith('SELECT role,is_staff')) return { rows: [{ role: 'admin', isStaff: true }] };
    return db.query(sql, params);
  } },
  tx:async (fn: (connection: typeof db) => unknown) => fn(db),
  currentAccountId: () => 7,
  runWithAccount: (account: number, fn: () => unknown) => {
    if (account !== 7) throw new Error('Unexpected tenant');
    return fn();
  },
}));
vi.mock('../metamodel.js', () => ({ accountId: async () => 7, accountTimezone: async () => 'UTC' }));
vi.mock('../files/storage.js', () => ({ readStored:vi.fn() }));
import { listMirrorSources, listMailboxMirrors, addMailboxMirror, removeMailboxMirror,
  mirrorMessages, mirrorMessage, setMirrorRead, mirrorAttachment, type MirrorViewer } from './mailbox-mirrors.js';
import { mailboxMirrorRouter } from './mailbox-mirror-routes.js';
const admin: MirrorViewer={ userId:11,role:'admin',isStaff:true };
const source={ id:71,email:'owner@example.test',mailboxId:91,owner:'Владелец',enabled:true,lastSyncAt:null };
const auditContext={ login:'admin',ip:'203.0.113.7',userAgent:'QA browser' };
const auditCalls=() => db.query.mock.calls.filter(([sql]) => String(sql).includes('INSERT INTO auth_audit'));
beforeEach(() => {
  db.query.mockReset().mockImplementation(async (sql: string) => ({
    rows:sql.includes('INSERT INTO auth_audit') ? [{ id:1 }] : [],rowCount:1,
  }));
});

describe('Явный просмотр чужой почты', () => {
  it.each(['member','auditor'] as const)('роль %s не получает ни список, ни чтение, ни вложения', async role => {
    const v: MirrorViewer={ ...admin,role:role as MirrorViewer['role'] };
    for (const call of [() => listMirrorSources(v),() => listMailboxMirrors(v),() => addMailboxMirror(v,71),
      () => removeMailboxMirror(v,1),() => mirrorMessages(v,1,{ folder:'inbox' }),() => mirrorMessage(v,1,51),
      () => setMirrorRead(v,1,51,true),() => mirrorAttachment(v,1,51,8)]) {
      await expect(call()).rejects.toMatchObject({ status:403 });
    }
    expect(db.query).not.toHaveBeenCalled();
  });
  it('администратор внешней учётки не получает почту сотрудников', async () => {
    await expect(listMirrorSources({ ...admin,isStaff:false })).rejects.toMatchObject({ status:403 });
  });
  it('список источников ограничен аккаунтом и не выбирает секреты', async () => {
    db.query.mockResolvedValue({ rows:[source] });
    await listMirrorSources(admin);
    const [sql,params]=db.query.mock.calls[0]!;
    expect(params).toEqual([7]); expect(sql).toContain('s.account_id=$1');
    expect(sql).not.toMatch(/imap_pass|smtp_pass|oauth|SELECT\s+\*/i);
  });
  it('чужой sourceId не создаёт просмотр и возвращает 404', async () => {
    db.query.mockResolvedValue({ rows:[] });
    await expect(addMailboxMirror(admin,999)).rejects.toMatchObject({ status:404 });
    expect(db.query.mock.calls[0]![1]).toEqual([7,11,999]);
    expect(db.query.mock.calls[0]![0]).toContain('s.account_id=$1 AND s.id=$3');
  });
  it('чужой просмотр не открывает письма', async () => {
    db.query.mockResolvedValue({ rows:[] });
    await expect(mirrorMessage(admin,999,51)).rejects.toMatchObject({ status:404 });
    expect(db.query).toHaveBeenCalledTimes(1);
    expect(db.query.mock.calls[0]![1]).toEqual([7,11,999]);
  });
  it('личное прочтение пишет только overlay, а не письмо владельца', async () => {
    db.query.mockResolvedValueOnce({ rows:[source] }).mockResolvedValueOnce({ rows:[{ message_id:51 }] });
    await setMirrorRead(admin,4,51,true);
    const [sql,params]=db.query.mock.calls[1]!;
    expect(params).toEqual([7,91,71,['owner@example.test'],4,51,true]);
    expect(sql).toContain('INSERT INTO email_mailbox_mirror_reads');
    expect(sql).toContain('m.mailbox_id=$2'); expect(sql).toContain('m.imap_account_id = $3');
    expect(sql).not.toMatch(/UPDATE\s+email_messages|email_imap_accounts/i);
  });
  it('подмена messageId при отметке не создаёт overlay', async () => {
    db.query.mockResolvedValueOnce({ rows:[source] }).mockResolvedValueOnce({ rows:[] });
    await expect(setMirrorRead(admin,4,999,false)).rejects.toMatchObject({ status:404 });
  });
  it('непрочитанность берётся из личной отметки, игнорируя is_read владельца', async () => {
    db.query.mockResolvedValueOnce({ rows:[source] }).mockResolvedValueOnce({ rows:[] });
    await mirrorMessages(admin,4,{ folder:'inbox',q:'100%_!',before:{ date:'2026-10-25T00:00:00Z',id:9 } });
    const [sql,params]=db.query.mock.calls[1]!;
    expect(sql).toContain('NOT COALESCE(r.is_read,FALSE)'); expect(sql).not.toContain('m.is_read');
    expect(params).toEqual([7,91,71,['owner@example.test'],4,'inbox','%100\\%\\_!%','2026-10-25T00:00:00Z',9]);
    expect(sql).toContain('LIMIT 51');
  });
  it('страница не теряет 51-е письмо: лишняя строка служит признаком продолжения', async () => {
    db.query.mockResolvedValueOnce({ rows:[source] }).mockResolvedValueOnce({ rows:Array.from({ length:51 },(_,id) => ({ id })) });
    const r=await mirrorMessages(admin,4,{ folder:'inbox' });
    expect(r.messages).toHaveLength(50); expect(r.hasMore).toBe(true);
  });
  it('вложение требует одновременно доступ к просмотру, письму и файлу', async () => {
    db.query.mockResolvedValueOnce({ rows:[source] }).mockResolvedValueOnce({ rows:[] });
    await expect(mirrorAttachment(admin,4,51,999)).rejects.toMatchObject({ status:404 });
    expect(db.query.mock.calls[1]![1]).toEqual([7,91,71,['owner@example.test'],51,999]);
  });
});

describe('постоянный аудит привилегированного доступа (#203)',() => {
  it('поиск пишет сотрудника, IP и ящик, сохраняя запрос и содержимое письма приватными',async () => {
    db.query.mockResolvedValueOnce({ rows:[source] }).mockResolvedValueOnce({ rows:[{ id:51,preview:'private body' }] });
    await mirrorMessages(admin,4,{ folder:'inbox',q:'private search' },auditContext);
    const [sql,params]=auditCalls()[0]!;
    expect(sql).toContain('s.account_id=$1 AND s.id=$7');
    expect(sql).toContain("'ownerId',s.user_id");
    expect(params.slice(0,5)).toEqual([7,'admin','203.0.113.7','mailbox_mirror_search','QA browser']);
    expect(JSON.parse(params[5])).toEqual({ sourceId:71,mirrorId:4,folder:'inbox',viewerId:11 });
    expect(JSON.stringify(params)).not.toContain('private');
  });

  it('открытие письма и запрос вложения оставляют разные записи',async () => {
    db.query.mockResolvedValueOnce({ rows:[source] }).mockResolvedValueOnce({ rows:[{ id:51,bodyText:'private body' }] })
      .mockResolvedValueOnce({ rows:[] });
    await mirrorMessage(admin,4,51,auditContext);
    db.query.mockResolvedValueOnce({ rows:[source] }).mockResolvedValueOnce({ rows:[{ filename:'private.txt',storageKey:'private-key' }] });
    await mirrorAttachment(admin,4,51,8,auditContext);
    const calls=auditCalls();
    expect(calls.map(([,params]) => params[3])).toEqual(['mailbox_mirror_opened','mailbox_mirror_attachment']);
    expect(JSON.parse(calls[1]![1][5])).toEqual({ sourceId:71,mirrorId:4,messageId:51,attachmentId:8,viewerId:11 });
    expect(JSON.stringify(calls)).not.toMatch(/private body|private\.txt|private-key/);
  });

  it('добавление и удаление просмотра журналируются независимо от удаляемого overlay',async () => {
    db.query.mockResolvedValueOnce({ rows:[{ id:4 }] });
    await addMailboxMirror(admin,71,auditContext);
    db.query.mockResolvedValueOnce({ rows:[{ sourceId:71 }] });
    await removeMailboxMirror(admin,4,auditContext);
    expect(auditCalls().map(([,params]) => params[3])).toEqual(['mailbox_mirror_added','mailbox_mirror_removed']);
    expect(db.query.mock.calls.some(([sql]) => /DELETE FROM auth_audit/i.test(sql))).toBe(false);
  });

  it('при недоступном журнале содержимое письма не возвращается',async () => {
    db.query.mockResolvedValueOnce({ rows:[source] }).mockResolvedValueOnce({ rows:[{ id:51,bodyText:'private body' }] })
      .mockResolvedValueOnce({ rows:[] }).mockRejectedValueOnce(new Error('database error with private detail'));
    await expect(mirrorMessage(admin,4,51,auditContext)).rejects.toMatchObject({ status:503 });
  });

  it('исчезнувший или чужой источник не даёт продолжить чтение без записи в журнале',async () => {
    db.query.mockResolvedValueOnce({ rows:[source] }).mockResolvedValueOnce({ rows:[] }).mockResolvedValueOnce({ rows:[] });
    await expect(mirrorMessages(admin,4,{ folder:'inbox' },auditContext)).rejects.toMatchObject({ status:503 });
  });
});

function route(url: string, method: string, body: unknown, query: Record<string,string>={}) {
  return new Promise((resolve,reject) => {
    const req={ method,url,body,query,ip:'::ffff:203.0.113.7',headers:{ 'user-agent':'QA browser' },
      auth:{ ...admin,login:'admin',accountId:7 } } as unknown as Request;
    const res={ json:resolve,status:() => res } as unknown as Response;
    mailboxMirrorRouter(req,res,(e?: unknown) => reject(e ?? new Error('Не найден маршрут')));
  });
}
describe('Ввод маршрутов просмотра', () => {
  it('маршрут передаёт реальный контекст сессии и IP в аудит',async () => {
    db.query.mockResolvedValueOnce({ rows:[source] }).mockResolvedValueOnce({ rows:[] });
    await route('/mail/mirrors/4/messages','GET',undefined,{ folder:'inbox' });
    expect(auditCalls()[0]![1].slice(0,5)).toEqual([7,'admin','203.0.113.7','mailbox_mirror_folder','QA browser']);
  });
  it.each([
    ['/mail/mirrors','POST',{ sourceId:0 },{}],
    ['/mail/mirrors','POST',{ sourceId:71,viewerId:99 },{}],
    ['/mail/mirrors/4/messages','GET',undefined,{ folder:'nope' }],
    ['/mail/mirrors/4/messages','GET',undefined,{ beforeId:'9' }],
    ['/mail/mirrors/4/messages/51/read','PUT',{ read:'true' },{}],
  ])('отклоняет неверный ввод %s %s', async (url,method,body,query) => {
    await expect(route(url as string,method as string,body,query as Record<string,string>)).rejects.toHaveProperty('issues');
    expect(db.query).not.toHaveBeenCalled();
  });
});
