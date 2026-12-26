import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { getMailSettings, saveDraft, saveMailSettings, type MailViewer } from '../src/email/model.js';

/**
 * Фирменное оформление письма (миграция 0217): черновик хранит выбор и
 * открывается с ним, у ящика есть оформление по умолчанию, а мусорное
 * значение база не примет.
 */
const SLOW = { timeout: 60000 };
const MARK = `MAILBRAND-${Date.now()}`;
let userId: number;
let mailboxId: number;
let viewer: MailViewer;

beforeAll(async () => {
  const acc = await accountId();
  userId = (await pool.query(
    `INSERT INTO users (account_id, login, name, surname) VALUES ($1,$2,'Brand','Tester') RETURNING id`,
    [acc, `${MARK}-user`]
  )).rows[0].id as number;
  viewer = { userId, role: 'member' };
  mailboxId = (await pool.query(
    `INSERT INTO email_mailboxes (account_id, user_id, email_address) VALUES ($1,$2,$3) RETURNING id`,
    [acc, userId, `${MARK.toLowerCase()}@avateam.ru`]
  )).rows[0].id as number;
}, 60000);

afterAll(async () => {
  await pool.query(`DELETE FROM email_messages WHERE mailbox_id=$1`, [mailboxId]);
  await pool.query(`DELETE FROM email_mailboxes WHERE id=$1`, [mailboxId]);
  await pool.query(`DELETE FROM users WHERE id=$1`, [userId]);
});

describe('оформление письма', () => {
  it('черновик хранит оформление, смена и снятие сохраняются', SLOW, async () => {
    const draft = await saveDraft(viewer, { to: '', subject: 'КП', text: 'Текст', brand: 'secondary' });
    expect(draft.brand).toBe('secondary');

    const changed = await saveDraft(viewer, { to: '', subject: 'КП', text: 'Текст', brand: 'primary', draftId: draft.id });
    expect(changed.id).toBe(draft.id);
    expect(changed.brand).toBe('primary');

    const cleared = await saveDraft(viewer, { to: '', subject: 'КП', text: 'Текст', brand: null, draftId: draft.id });
    expect(cleared.brand).toBeNull();
  });

  it('оформление ящика по умолчанию сохраняется и снимается', SLOW, async () => {
    expect((await getMailSettings(viewer)).defaultBrand).toBeNull();
    expect((await saveMailSettings(viewer, { defaultBrand: 'primary' })).defaultBrand).toBe('primary');
    // Частичный патч других настроек выбор не сбрасывает.
    expect((await saveMailSettings(viewer, { density: 'compact' })).defaultBrand).toBe('primary');
    expect((await saveMailSettings(viewer, { defaultBrand: null })).defaultBrand).toBeNull();
  });

  it('некорректный формат оформления база не принимает', SLOW, async () => {
    const draft = await saveDraft(viewer, { to: '', subject: 'x', text: 'x' });
    await expect(pool.query(`UPDATE email_messages SET brand='INVALID BRAND!' WHERE id=$1`, [draft.id]))
      .rejects.toMatchObject({ code: '23514' });
  });
});
