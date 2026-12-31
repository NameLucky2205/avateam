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

describe('обработка неактивных и недоступных сотрудников в правилах (#567)', () => {
  beforeEach(() => { query.mockReset(); save.mockReset(); });

  it('разрешает сохранить настройки и отключить правило, если деактивированный сотрудник своего аккаунта уже был в правиле', async () => {
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM users u')) {
        return {
          rows: [
            { id: 10, name: 'Иван Архивный', isActiveOperator: false, isStaffUser: true },
            { id: 11, name: 'Мария Активная', isActiveOperator: true, isStaffUser: true },
          ],
          rowCount: 2,
        };
      }
      if (sql.includes('FROM account_settings')) {
        return {
          rows: [{
            value: {
              rules: [{ id: 'r1', name: 'Линия 1', enabled: true, operatorIds: [10, 11], responsibleId: 10 }],
              operatorSkills: [],
              warningMinutes: 15,
            },
          }],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    });

    // Смена warningMinutes без удаления деактивированного сотрудника из существующего правила не блокируется.
    const savedWarn = await saveRoutingSettings(3, {
      rules: [{ id: 'r1', name: 'Линия 1', enabled: true, operatorIds: [10, 11], responsibleId: 10 }],
      warningMinutes: 30,
    });
    expect(savedWarn.warningMinutes).toBe(30);
    expect(save).toHaveBeenCalledTimes(1);

    // Отключение правила с деактивированным сотрудником также сохраняется.
    const savedDisabled = await saveRoutingSettings(3, {
      rules: [{ id: 'r1', name: 'Линия 1', enabled: false, operatorIds: [10], responsibleId: null }],
      warningMinutes: 30,
    });
    expect(savedDisabled.rules[0]?.enabled).toBe(false);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('отклоняет новое добавление неактивного сотрудника в активное правило с указанием правила и имени сотрудника', async () => {
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM users u')) {
        return {
          rows: [{ id: 10, name: 'Иван Архивный', isActiveOperator: false, isStaffUser: true }],
          rowCount: 1,
        };
      }
      if (sql.includes('FROM account_settings')) {
        return { rows: [{ value: { rules: [], operatorSkills: [], warningMinutes: 15 } }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });

    await expect(saveRoutingSettings(3, {
      rules: [{ id: 'r2', name: 'Ночная линия', enabled: true, operatorIds: [10] }],
    })).rejects.toMatchObject({
      status: 400,
      message: expect.stringMatching(/Ночная линия.*Иван Архивный/),
    });
    expect(save).not.toHaveBeenCalled();
  });

  it('всегда отклоняет пользователя другого аккаунта или не-сотрудника, даже в отключённом правиле', async () => {
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM users u')) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes('FROM account_settings')) {
        return { rows: [{ value: { rules: [], operatorSkills: [], warningMinutes: 15 } }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });

    await expect(saveRoutingSettings(3, {
      rules: [{ id: 'r3', name: 'Скрытое правило', enabled: false, operatorIds: [999] }],
    })).rejects.toMatchObject({
      status: 400,
      message: expect.stringMatching(/Скрытое правило.*#999/),
    });
    expect(save).not.toHaveBeenCalled();
  });
});
