import { describe, expect, it, vi } from 'vitest';

const query = vi.hoisted(() => vi.fn(async () => ({ rowCount: 3 })));
vi.mock('../src/db.js', () => ({ pool: { query } }));
vi.mock('../src/metamodel.js', () => ({ accountId: async () => 7 }));

import { applyRule, previewRule, type MailRule } from '../src/email/rules.js';

describe('применение правила к старым письмам', () => {
  it('ограничивает встроенную полку входящими письмами владельца', async () => {
    const rule: MailRule = { id: 1, matchType: 'from_email', pattern: 'A@EXAMPLE.COM', category: 'service' };
    expect(await applyRule(11, rule)).toBe(3);
    const [sql, args] = query.mock.lastCall as [string, unknown[]];
    expect(sql).toContain('m.folder = $5');
    expect(sql).toContain('b.user_id = $4');
    expect(sql).toContain('NOT m.category_manual');
    expect(args).toEqual([7, 'service', 'a@example.com', 11, 'inbox']);
  });

  it('назначает личную полку только входящим письмам владельца', async () => {
    const rule: MailRule = { id: 2, matchType: 'from_domain', pattern: 'example.com', category: null, labelId: 42 };
    expect(await applyRule(11, rule)).toBe(3);
    const [sql, args] = query.mock.lastCall as [string, unknown[]];
    expect(sql).toContain('INSERT INTO email_message_labels');
    expect(sql).toContain('m.folder = $5');
    expect(sql).toContain('b.user_id = $4');
    expect(args).toEqual([7, 42, 'example.com', 11, 'inbox']);
  });

  it('обрабатывает весь выбранный ящик, включая ручные категории, сохраняя владельца и направление', async () => {
    await applyRule(11, { id: 3, matchType: 'subject', pattern: 'договор', category: 'personal' }, {
      folder: null, scope: { kind: 'box', id: 42, email: 'me@example.com' }, overrideManual: true,
    });
    const [sql, args] = query.mock.lastCall as [string, unknown[]];
    expect(sql).not.toContain('m.folder =');
    expect(sql).not.toContain('AND NOT m.category_manual');
    expect(sql).toContain('category_manual = true');
    expect(sql).toContain("m.direction = 'in'");
    expect(sql).toContain('b.user_id = $4');
    expect(sql).toContain('b.account_id = $1');
    expect(sql).toContain('m.imap_account_id = $5');
    expect(args).toEqual([7, 'personal', 'договор', 11, 42, ['me@example.com']]);
  });

  it('ограничивает личную полку архивом выбранного ящика', async () => {
    await applyRule(11, { id: 4, matchType: 'from_email', pattern: 'a@example.com', category: null, labelId: 9 }, {
      folder: 'archive', scope: { kind: 'box', id: 42, email: 'me@example.com' },
    });
    const [sql, args] = query.mock.lastCall as [string, unknown[]];
    expect(sql).toContain('m.folder = $5');
    expect(sql).toContain('m.imap_account_id = $6');
    expect(sql).toContain('ON CONFLICT');
    expect(args).toEqual([7, 9, 'a@example.com', 11, 'archive', 42, ['me@example.com']]);
  });

  it('для избранного применяет тот же отбор, что список писем', async () => {
    await applyRule(11, { id: 5, matchType: 'subject', pattern: 'test', category: 'personal' }, { folder: 'starred' });
    const [sql] = query.mock.lastCall as [string, unknown[]];
    expect(sql).toContain("m.is_starred AND m.folder NOT IN ('trash', 'spam')");
    expect(sql).not.toContain('m.folder =');
  });

  it('правило с imapAccountId всегда фильтрует по m.imap_account_id даже без options.scope (#471)', async () => {
    const scopedRule: MailRule = {
      id: 6, matchType: 'from_domain', pattern: 'promo.example', category: null, folder: 'trash', imapAccountId: 42,
    };
    await applyRule(11, scopedRule);
    const [sql, args] = query.mock.lastCall as [string, unknown[]];
    expect(sql).toContain('m.imap_account_id = $6');
    expect(args).toEqual([7, null, 'promo.example', 11, 'inbox', 42, 'trash']);

    query.mockResolvedValueOnce({ rows: [{ n: 2 }] } as never);
    query.mockResolvedValueOnce({ rows: [] } as never);
    await previewRule(11, scopedRule, { scope: { kind: 'all' } });
    const [previewSql, previewArgs] = query.mock.lastCall as [string, unknown[]];
    expect(previewSql).toContain('m.imap_account_id = $6');
    expect(previewArgs).toEqual([7, null, 'promo.example', 11, 'inbox', 42]);
  });
});
