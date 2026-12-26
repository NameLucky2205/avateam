import { testMemberMcpAccess } from './helpers/mcp-policy.js';
import type { Server } from 'node:http';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool, runWithAccount } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { createApiKey } from '../src/mcp/keys.js';
import { mcpRouter } from '../src/mcp/routes.js';
import { tools } from '../src/mcp/tools.js';
import { addMailboxMirror } from '../src/email/mailbox-mirrors.js';
import { supervisorIds } from '../src/helpdesk/escalation.js';

// Интеграционный тест MCP-инструментов почты — живая база
// (CI или одноразовый Postgres). Только синтетические пользователи, ящики и
// письма с меткой MARK; всё удаляется в afterAll.
const SLOW = { timeout: 60000 };
const MARK = `MCPMAIL${Date.now()}`;
const mark = MARK.toLowerCase();

let acc: number, admin: number, member: number;
let adminBox: number, adminSource: number, memberBox: number, memberSource: number;
let label: number, mirrorId: number;
let adminKey: string, memberKey: string, readKey: string, legacyKey: string;
let server: Server, base: string;
const msg: Record<string, number> = {};

interface Reply { error?: { code: number; message: string }; result?: { tools?: { name: string }[]; structuredContent?: Record<string, unknown> } }

async function rpc(key: string, method: string, params?: unknown): Promise<Reply> {
  const res = await fetch(base + '/api/mcp', {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  expect(res.status).toBe(200);
  return res.json() as Promise<Reply>;
}
const call = (key: string, name: string, args: unknown = {}): Promise<Reply> => rpc(key, 'tools/call', { name, arguments: args });
const out = (r: Reply): Record<string, unknown> => {
  if (r.error) throw new Error(`MCP error ${r.error.code}: ${r.error.message}`);
  return r.result!.structuredContent!;
};
const folderOf = async (id: number): Promise<{ folder: string; is_read: boolean; category: string | null }> =>
  (await pool.query('SELECT folder, is_read, category FROM email_messages WHERE id=$1', [id])).rows[0];

beforeAll(async () => {
  acc = await accountId();
  const user = async (suffix: string, role: string, kind: string): Promise<number> => Number((await pool.query(
    `INSERT INTO users(account_id,login,name,role,kind) VALUES($1,$2,$2,$3,$4) RETURNING id`, [acc, MARK + suffix, role, kind],
  )).rows[0].id);
  // Администратор — учётка вида «агент», а не сотрудник (GitLab #302). Аккаунт
  // общий с остальными файлами, идущими параллельно: администратора-сотрудника
  // эскалация SLA из ticket-queue.test.ts считала руководителем поддержки
  // (helpdesk/escalation.ts, supervisorIds), писала ему уведомление, а afterAll
  // здесь удалял его посреди чужого прохода — и «жучок №208» падал. Агента ИИ
  // руководителем не считают, а ключу MCP вид владельца безразличен.
  admin = await user('admin', 'admin', 'agent');
  member = await user('member', 'member', 'staff');
  await testMemberMcpAccess(acc, member, true);
  await pool.query(`INSERT INTO team_members(team_id,user_id) SELECT t.id,u FROM teams t
    CROSS JOIN unnest($2::bigint[]) u WHERE t.account_id=$1 AND t.is_default ON CONFLICT DO NOTHING`, [acc, [admin, member]]);
  const box = async (userId: number, who: string): Promise<[number, number]> => {
    const b = Number((await pool.query('INSERT INTO email_mailboxes(account_id,user_id,email_address) VALUES($1,$2,$3) RETURNING id',
      [acc, userId, `${mark}-${who}@internal.test`])).rows[0].id);
    const s = Number((await pool.query(`INSERT INTO email_imap_accounts(account_id,user_id,mailbox_id,imap_host,imap_user,enabled)
      VALUES($1,$2,$3,'imap.example.test',$4,false) RETURNING id`, [acc, userId, b, `${mark}-${who}@example.test`])).rows[0].id);
    return [b, s];
  };
  [adminBox, adminSource] = await box(admin, 'admin');
  [memberBox, memberSource] = await box(member, 'member');
  const put = async (key: string, boxId: number, source: number, p: { folder?: string; from: string; subject: string; read?: boolean; listId?: string; to?: string }): Promise<void> => {
    msg[key] = Number((await pool.query(
      `INSERT INTO email_messages(account_id,mailbox_id,folder,direction,from_email,to_addrs,subject,body_text,is_read,imap_account_id,list_id,sent_at)
       VALUES($1,$2,$3,'in',$4,$5::jsonb,$6,'synthetic body',$7,$8,$9, now() - ($10 || ' minutes')::interval) RETURNING id`,
      [acc, boxId, p.folder ?? 'inbox', p.from, JSON.stringify([{ email: p.to ?? `${mark}-x@example.test` }]), `${MARK} ${p.subject}`,
        p.read ?? false, source, p.listId ?? null, String(Object.keys(msg).length)],
    )).rows[0].id);
  };
  for (let i = 0; i < 5; i += 1) await put(`promo${i}`, adminBox, adminSource, { from: `deals@promo.${mark}.test`, subject: `Скидка ${i}`, listId: `weekly.${mark}.test` });
  await put('boss', adminBox, adminSource, { from: `boss@corp.${mark}.test`, subject: 'Отчёт', read: true });
  // У письма нет List-Id, но есть заголовки отписки — как у многих рассылок.
  await pool.query('UPDATE email_messages SET list_unsubscribe=$2, list_unsubscribe_post=$3 WHERE id=$1', [msg.boss,
    `<mailto:stop-${mark}@corp.${mark}.test?subject=unsubscribe>, <https://corp.${mark}.test/unsubscribe/abc>`, 'List-Unsubscribe=One-Click']);
  await put('spam', adminBox, adminSource, { folder: 'spam', from: `friend@corp.${mark}.test`, subject: 'Не спам' });
  await put('outbox', adminBox, adminSource, { folder: 'outbox', from: `deals@promo.${mark}.test`, subject: 'В очереди' });
  await put('foreign', memberBox, memberSource, { from: `deals@promo.${mark}.test`, subject: 'Чужое' });
  label = Number((await pool.query(`INSERT INTO email_labels(account_id,user_id,name) VALUES($1,$2,$3) RETURNING id`, [acc, admin, MARK + 'label'])).rows[0].id);
  mirrorId = (await runWithAccount(acc, () => addMailboxMirror({ userId: admin, role: 'admin', isStaff: true }, memberSource))).id;

  const all = tools.map((t) => t.name);
  adminKey = (await createApiKey({ userId: admin, role: 'admin', isStaff: true }, MARK + 'admin', acc, {}, { roleLimit: 'admin', allowedTools: all })).token;
  memberKey = (await createApiKey({ userId: member, role: 'member', isStaff: true }, MARK + 'member', acc, {}, { roleLimit: 'member', allowedTools: all })).token;
  readKey = (await createApiKey({ userId: admin, role: 'admin', isStaff: true }, MARK + 'read', acc, {}, { roleLimit: 'admin', allowedTools: ['mail_list_messages', 'mail_get_message'] })).token;
  legacyKey = `mcp_${MARK}_legacy`;
  const { createHash } = await import('node:crypto');
  await pool.query('INSERT INTO api_keys(account_id,user_id,name,token_hash) VALUES($1,$2,$3,$4)',
    [acc, admin, MARK + 'legacy', createHash('sha256').update(legacyKey).digest('hex')]);

  const app = express(); app.use(express.json()); app.use('/api', mcpRouter);
  await new Promise<void>((resolve) => { server = app.listen(0, () => {
    const addr = server.address(); base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`; resolve();
  }); });
}, SLOW.timeout);

afterAll(async () => {
  await testMemberMcpAccess(acc, member, false);
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  if (!admin) return;
  const users = [admin, member];
  await pool.query('DELETE FROM api_keys WHERE account_id=$1 AND user_id=ANY($2::bigint[])', [acc, users]);
  await pool.query("DELETE FROM auth_audit WHERE account_id=$1 AND details->>'viewerId' = ANY($2::text[])", [acc, users.map(String)]);
  await pool.query('DELETE FROM email_mailbox_mirrors WHERE account_id=$1 AND viewer_id=ANY($2::bigint[])', [acc, users]);
  await pool.query('DELETE FROM mail_rules WHERE account_id=$1 AND user_id=ANY($2::bigint[])', [acc, users]);
  await pool.query('DELETE FROM email_messages WHERE account_id=$1 AND mailbox_id=ANY($2::bigint[])', [acc, [adminBox, memberBox]]);
  await pool.query('DELETE FROM email_labels WHERE account_id=$1 AND user_id=ANY($2::bigint[])', [acc, users]);
  await pool.query('DELETE FROM email_imap_accounts WHERE account_id=$1 AND user_id=ANY($2::bigint[])', [acc, users]);
  await pool.query('DELETE FROM email_mailboxes WHERE account_id=$1 AND user_id=ANY($2::bigint[])', [acc, users]);
  await pool.query('UPDATE domain_events SET actor_id=NULL WHERE account_id=$1 AND actor_id=ANY($2::bigint[])', [acc, users]);
  await pool.query('DELETE FROM notifications WHERE user_id=ANY($1::bigint[])', [users]);
  await pool.query('DELETE FROM team_members WHERE user_id=ANY($1::bigint[])', [users]);
  await pool.query('DELETE FROM users WHERE account_id=$1 AND id=ANY($2::bigint[])', [acc, users]);
}, SLOW.timeout);

describe('MCP: тест не мешает соседним файлам на общей базе (GitLab #302)', () => {
  it('временные пользователи не попадают в руководители поддержки', SLOW, async () => {
    expect(await supervisorIds(pool, acc)).not.toContain(admin);
    expect(await supervisorIds(pool, acc)).not.toContain(member);
  });
});

describe('MCP: права на инструменты почты', () => {
  it('ключ видит и вызывает только разрешённое; старый ключ без списка почту не получает', SLOW, async () => {
    const listed = (await rpc(readKey, 'tools/list')).result?.tools?.map((t) => t.name).sort();
    expect(listed).toEqual(['mail_get_message', 'mail_list_messages']);
    expect((await call(readKey, 'mail_update_messages', { action: 'read', ids: [msg.boss], dry_run: false })).error).toMatchObject({ code: -32000 });
    const legacy = (await rpc(legacyKey, 'tools/list')).result?.tools?.map((t) => t.name) ?? [];
    expect(legacy).toContain('get_record');
    expect(legacy.some((n) => n.startsWith('mail_'))).toBe(false);
    expect((await call(legacyKey, 'mail_list_messages', {})).error).toMatchObject({ code: -32000 });
  });

  it('initialize: памятка о почте — только ключу с почтой', SLOW, async () => {
    const init = (r: Reply): string => String((r.result as Record<string, unknown> | undefined)?.instructions ?? '');
    expect(init(await rpc(adminKey, 'initialize'))).toContain('ПОЧТА');
    expect(init(await rpc(legacyKey, 'initialize'))).not.toContain('ПОЧТА');
  });

  it('ящики: свой ящик и просмотр сотрудника у администратора; у участника просмотров нет', SLOW, async () => {
    const a = out(await call(adminKey, 'mail_list_mailboxes'));
    expect((a.boxes as Array<{ id: number }>).map((b) => b.id)).toEqual([adminSource]);
    expect(a.mirrors).toEqual([expect.objectContaining({ mirrorId, readOnly: true })]);
    const m = out(await call(memberKey, 'mail_list_mailboxes'));
    expect((m.boxes as Array<{ id: number }>).map((b) => b.id)).toEqual([memberSource]);
    expect(m.mirrors).toEqual([]);
  });

  it('чужой ящик и чужое письмо недоступны; просмотр сотрудника — только администратору', SLOW, async () => {
    expect((await call(adminKey, 'mail_list_messages', { mailboxId: memberSource })).error?.message).toContain('не найден');
    expect((await call(adminKey, 'mail_get_message', { id: msg.foreign })).error).toBeDefined();
    const mirrored = out(await call(adminKey, 'mail_get_message', { id: msg.foreign, mirrorId }));
    expect(mirrored).toMatchObject({ id: msg.foreign, readOnly: true });
    expect((await call(memberKey, 'mail_list_messages', { mirrorId })).error).toMatchObject({ code: -32000 });
    // Изменение письма сотрудника через свой ключ не проходит: его просто нет в выборке.
    const r = out(await call(adminKey, 'mail_update_messages', { action: 'trash', ids: [msg.foreign], dry_run: false }));
    expect(r.changed).toBe(0);
    expect((await folderOf(msg.foreign)).folder).toBe('inbox');
  });
});

describe('MCP: чтение почты', () => {
  it('папки и полки со счётчиками', SLOW, async () => {
    const r = out(await call(adminKey, 'mail_list_folders', { mailboxId: adminSource }));
    const inbox = (r.folders as Array<{ key: string; total: number; unread: number }>).find((f) => f.key === 'inbox');
    expect(inbox).toMatchObject({ total: 6, unread: 5 });
    expect((r.shelves as { labels: Array<{ id: number }> }).labels.map((l) => l.id)).toContain(label);
  });

  it('поиск по домену и непрочитанным, страницы по offset', SLOW, async () => {
    const first = out(await call(adminKey, 'mail_list_messages', { fromDomain: `promo.${mark}.test`, unread: true, limit: 2 }));
    expect(first.total).toBe(5);
    expect((first.data as unknown[]).length).toBe(2);
    expect(first.nextOffset).toBe(2);
    const last = out(await call(adminKey, 'mail_list_messages', { fromDomain: `promo.${mark}.test`, limit: 2, offset: 4 }));
    expect(last.nextOffset).toBeNull();
    expect((await call(adminKey, 'mail_list_messages', { since: 'вчера' })).error?.code).toBe(-32602);
  });

  it('письмо целиком: заголовки, List-Id, вложения — без пометки прочитанным', SLOW, async () => {
    const r = out(await call(adminKey, 'mail_get_message', { id: msg.promo0 }));
    expect(r).toMatchObject({ id: msg.promo0, listId: `weekly.${mark}.test`, bodyText: 'synthetic body', bodyTruncated: false, attachments: [] });
    expect((await folderOf(msg.promo0)).is_read).toBe(false);
    // Заголовка отписки у письма не было — поле есть, но пустое.
    expect(r.listUnsubscribe).toBeNull();
  });

  it('List-Unsubscribe отдаётся и при пустом List-Id: ссылки, mailto, отписка одним запросом', SLOW, async () => {
    const r = out(await call(adminKey, 'mail_get_message', { id: msg.boss }));
    expect(r.listId).toBeNull();
    expect(r.listUnsubscribe).toEqual({
      http: [`https://corp.${mark}.test/unsubscribe/abc`],
      mailto: [`mailto:stop-${mark}@corp.${mark}.test?subject=unsubscribe`],
      oneClick: true,
    });
  });
});

describe('MCP: массовые действия с предпросмотром', () => {
  it('по умолчанию dry_run: показывает затронутое и ничего не меняет', SLOW, async () => {
    const r = out(await call(adminKey, 'mail_update_messages', { action: 'archive', fromDomain: `promo.${mark}.test` }));
    expect(r).toMatchObject({ dryRun: true, matched: 5, changed: 0 });
    expect((r.sample as unknown[]).length).toBe(5);
    expect((await folderOf(msg.promo1)).folder).toBe('inbox');
  });

  it('предел: больше max_affected — отказ без изменений', SLOW, async () => {
    const r = await call(adminKey, 'mail_update_messages', { action: 'read', fromDomain: `promo.${mark}.test`, dry_run: false, max_affected: 3 });
    expect(r.error?.message).toContain('больше предела 3');
    expect((await folderOf(msg.promo1)).is_read).toBe(false);
  });

  it('без условий отбора — отказ: «всё подряд» случайно не меняем', SLOW, async () => {
    expect((await call(adminKey, 'mail_update_messages', { action: 'trash', dry_run: false })).error?.code).toBe(-32602);
  });

  it('применение: прочитано и полка; «Исходящие» не трогаются; журнал записан', SLOW, async () => {
    const r = out(await call(adminKey, 'mail_update_messages', {
      action: 'move', fromDomain: `promo.${mark}.test`, folder: 'inbox', targetCategory: 'newsletter', targetLabelId: label, dry_run: false,
    }));
    expect(r).toMatchObject({ dryRun: false, changed: 5 });
    expect((await folderOf(msg.promo2)).category).toBe('newsletter');
    expect((await pool.query('SELECT 1 FROM email_message_labels WHERE message_id=$1 AND label_id=$2', [msg.promo2, label])).rowCount).toBe(1);
    const t = out(await call(adminKey, 'mail_update_messages', { action: 'trash', from: `promo.${mark}`, folder: 'outbox', dry_run: false }));
    expect(t.changed).toBe(0);
    expect((await folderOf(msg.outbox)).folder).toBe('outbox');
    const audit = (await pool.query(
      `SELECT details FROM auth_audit WHERE account_id=$1 AND event='mail_agent_update' AND details->>'viewerId'=$2 ORDER BY id DESC LIMIT 1`,
      [acc, String(admin)])).rows[0]?.details;
    expect(audit).toMatchObject({ via: 'mcp', action: 'move', count: 5, category: 'newsletter', labelId: label });
    expect(JSON.stringify(audit)).not.toContain('Скидка');
  });

  it('спам и обратно, корзина без окончательного удаления', SLOW, async () => {
    out(await call(adminKey, 'mail_update_messages', { action: 'not_spam', ids: [msg.spam], dry_run: false }));
    expect((await folderOf(msg.spam)).folder).toBe('inbox');
    out(await call(adminKey, 'mail_update_messages', { action: 'spam', ids: [msg.spam], dry_run: false }));
    expect((await folderOf(msg.spam)).folder).toBe('spam');
    out(await call(adminKey, 'mail_update_messages', { action: 'trash', ids: [msg.spam], dry_run: false }));
    out(await call(adminKey, 'mail_update_messages', { action: 'trash', ids: [msg.spam], dry_run: false }));
    expect((await folderOf(msg.spam)).folder).toBe('trash');
  });
});

describe('MCP: правила сортировки', () => {
  let ruleId: number;
  it('создание, список, частичная правка сохраняет действия', SLOW, async () => {
    const created = out(await call(adminKey, 'mail_create_rule', {
      matchType: 'list_id', pattern: `weekly.${mark}.test`, folder: 'archive', markRead: true, priority: 10, mailboxId: adminSource,
    }));
    ruleId = Number(created.id);
    expect(created).toMatchObject({ folder: 'archive', markRead: true, priority: 10, enabled: true, mailboxId: adminSource });
    expect((await call(adminKey, 'mail_create_rule', { matchType: 'subject', pattern: 'xx' })).error?.code).toBe(-32602);
    expect((await call(adminKey, 'mail_create_rule', { matchType: 'subject', pattern: 'xx', folder: 'archive', mailboxId: memberSource })).error).toBeDefined();
    const updated = out(await call(adminKey, 'mail_update_rule', { id: ruleId, stopProcessing: true }));
    expect(updated).toMatchObject({ folder: 'archive', markRead: true, stopProcessing: true });
    const list = out(await call(adminKey, 'mail_list_rules'));
    expect(list.rules).toEqual([expect.objectContaining({ id: ruleId })]);
    expect((await call(memberKey, 'mail_update_rule', { id: ruleId, enabled: false })).error?.message).toContain('не найден');
  });

  it('применение к полученным: предпросмотр, затем изменение и журнал', SLOW, async () => {
    const dry = out(await call(adminKey, 'mail_apply_rule', { id: ruleId }));
    expect(dry).toMatchObject({ dryRun: true, matched: 5 });
    expect((await folderOf(msg.promo3)).folder).toBe('inbox');
    expect((await call(adminKey, 'mail_apply_rule', { id: ruleId, dry_run: false, max_affected: 2 })).error?.message).toContain('больше предела');
    const done = out(await call(adminKey, 'mail_apply_rule', { id: ruleId, dry_run: false }));
    expect(done).toMatchObject({ dryRun: false, matched: 5 });
    expect(await folderOf(msg.promo3)).toMatchObject({ folder: 'archive', is_read: true });
    expect((await pool.query(`SELECT 1 FROM auth_audit WHERE account_id=$1 AND event='mail_agent_rule_applied' AND details->>'ruleId'=$2`,
      [acc, String(ruleId)])).rowCount).toBe(1);
  });

  it('удаление: своё — да, повтор — 404', SLOW, async () => {
    expect(out(await call(adminKey, 'mail_delete_rule', { id: ruleId }))).toMatchObject({ ok: true });
    expect((await call(adminKey, 'mail_delete_rule', { id: ruleId })).error?.message).toContain('не найден');
  });
});
