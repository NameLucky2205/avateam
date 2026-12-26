import { beforeEach, describe, expect, it, vi } from 'vitest';
import { saveRoutingSettings } from './routing.js';

const { query, save } = vi.hoisted(() => ({ query: vi.fn(), save: vi.fn() }));
vi.mock('../db.js', () => ({ pool: { query } }));
vi.mock('../account-settings-audit.js', () => ({ saveAccountSetting: save }));

const box = { id: 'mail', name: 'Почта', channel: 'email', mailboxId: 7 };
const bot = { id: 'bot', name: 'Бот', channel: 'telegram', botId: 8 };

describe('проверка источников обращения при сохранении настроек', () => {
  beforeEach(() => { query.mockReset(); save.mockReset(); });

  it('не сохраняет личный ящик или ящик другого аккаунта', async () => {
    query.mockResolvedValue({ rows: [], rowCount: 0 });
    await expect(saveRoutingSettings(3, { rules: [box] })).rejects.toMatchObject({ status: 400 });
    expect(query).toHaveBeenCalledWith(expect.stringMatching(/email_imap_accounts.*account_id.*support_line/s), [3, [7]]);
    expect(save).not.toHaveBeenCalled();
  });

  it('отклоняет бота из другого канала или аккаунта', async () => {
    query.mockResolvedValue({ rows: [{ id: 8, channel: 'max' }], rowCount: 1 });
    await expect(saveRoutingSettings(3, { rules: [bot] })).rejects.toMatchObject({ status: 400 });
    expect(query).toHaveBeenCalledWith(expect.stringMatching(/channel_bots.*account_id/s), [3, [8]]);
    expect(save).not.toHaveBeenCalled();
  });

  it('для нескольких правил одной линии проверяет источник один раз', async () => {
    query.mockResolvedValue({ rows: [{ id: 8, channel: 'telegram' }], rowCount: 1 });
    const result = await saveRoutingSettings(3, { rules: [bot, { ...bot, id: 'bot2', topic: 'сеть' }] });
    expect(query).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledWith(expect.any(String), [3, [8]]);
    expect(save).toHaveBeenCalledWith(3, 'helpdesk.routing', result);
  });

  it('не принимает две разные настройки одного сотрудника', async () => {
    query.mockResolvedValue({ rowCount: 1 });
    const person = { userId: 8, skills: [] };
    await expect(saveRoutingSettings(3, { operatorSkills: [person, person] })).rejects.toMatchObject({ status: 400 });
    expect(save).not.toHaveBeenCalled();
  });
});
