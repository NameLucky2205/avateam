// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import type { NotificationPrefs, NotificationPrefsPatch } from './api';
import NotificationSettings from './NotificationSettings.vue';

const api = vi.hoisted(() => ({
  notificationDigest: vi.fn(), notificationPrefs: vi.fn(), saveNotificationPrefs: vi.fn(),
  telegramStatus: vi.fn(), requestNotificationEmailCode: vi.fn(), verifyNotificationEmail: vi.fn(),
}));
vi.mock('./api', () => ({ api }));
vi.mock('./notifications/BrowserNotifySection.vue', () => ({ default: { render: () => null } }));

let host: HTMLDivElement;
let app: App;
let prefs: NotificationPrefs;
const flush = async () => { await new Promise(resolve => setTimeout(resolve, 0)); await nextTick(); };
const checkbox = (channel: string, type = 'Комментарий') =>
  host.querySelector<HTMLButtonElement>(`[role="checkbox"][aria-label="${type} — ${channel}"]`)!;
const isChecked = (el: HTMLElement | null) => el?.getAttribute('aria-checked') === 'true';
const pickFrequency = async (label: string) => {
  const trigger = host.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="Частота сводки"]')!;
  trigger.focus();
  trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
  await flush();
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(el => el.textContent?.trim() === label)!;
  option.focus();
  option.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
  await flush();
};
const button = (label: string) => [...host.querySelectorAll('button')].find(item => item.textContent?.trim() === label)!;
async function mount() {
  app = createApp(NotificationSettings);
  app.mount(host);
  await flush();
}

beforeEach(() => {
  vi.resetAllMocks();
  host = document.createElement('div');
  document.body.append(host);
  prefs = {
    digestEnabled: true, digestTime: '09:00', digestDays: [1, 2, 3, 4, 5], mutedTypes: [],
    channels: { comment: { inApp: true, telegram: false } }, emailStatus: 'verified',
  };
  api.notificationDigest.mockResolvedValue({ groups: [], total: 0 });
  api.notificationPrefs.mockImplementation(async () => prefs);
  api.saveNotificationPrefs.mockImplementation(async (patch: NotificationPrefsPatch) => {
    prefs = { ...prefs, ...patch };
    return prefs;
  });
  api.telegramStatus.mockResolvedValue({ linked: true });
});

afterEach(() => {
  app.unmount();
  host.remove();
});

describe('матрица события и канала #41', () => {
  it.each(['notificationPrefs', 'notificationDigest'] as const)('при сбое %s ждёт повтора и сохраняет старые отключения', async failed => {
    prefs.mutedTypes = ['assigned'];
    prefs.channels = { ...prefs.channels, mention: { inApp: false, telegram: true, email: true } };
    api[failed].mockRejectedValueOnce(new Error('Ошибка загрузки'));
    await mount();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Ошибка загрузки');
    expect(checkbox('Почта')).toBeNull();
    expect(api.saveNotificationPrefs).not.toHaveBeenCalled();
    button('Повторить загрузку').click(); await flush();
    expect(isChecked(checkbox('Почта', 'Упоминание'))).toBe(true);
    checkbox('Браузер').click(); await flush();
    expect(prefs.mutedTypes).toEqual(['assigned']);
    expect(prefs.channels?.mention).toEqual({ inApp: false, telegram: true, email: true });
    expect(api.saveNotificationPrefs).toHaveBeenCalledOnce();
  });

  it('учитывает прежнюю пару настроек, почта выключена, каналы меняются независимо', async () => {
    await mount();
    expect(isChecked(checkbox('В приложении'))).toBe(true);
    expect(isChecked(checkbox('Telegram'))).toBe(false);
    expect(isChecked(checkbox('Почта'))).toBe(false);
    expect(isChecked(checkbox('Браузер'))).toBe(true);
    expect(isChecked(checkbox('Браузер', 'Просрочка SLA'))).toBe(false);
    checkbox('В приложении').click(); await flush();
    expect(prefs.channels?.comment).toEqual({ inApp: false, telegram: false, browser: true, email: false });
    checkbox('Почта').click(); await flush();
    checkbox('Браузер').click(); await flush();
    expect(prefs.channels?.comment).toEqual({ inApp: false, telegram: false, browser: false, email: true });
  });

  it('снятие старого mute включает только выбранный канал и сохраняет незнакомые события', async () => {
    prefs.mutedTypes = ['comment', 'custom_event'];
    await mount();
    expect(isChecked(checkbox('В приложении', 'Custom event'))).toBe(false);
    checkbox('Браузер').click(); await flush();
    expect(prefs.mutedTypes).toEqual(['custom_event']);
    expect(prefs.channels?.comment).toEqual({ inApp: false, telegram: false, browser: true, email: false });
  });

  it('при отсутствии SMTP почта недоступна с объяснением', async () => {
    prefs.emailStatus = 'unavailable';
    await mount();
    expect(checkbox('Почта').disabled).toBe(true);
    expect(host.textContent).toContain('Отправка почты не настроена');
    expect(api.requestNotificationEmailCode).not.toHaveBeenCalled();
  });

  it('отображает сохранённую подписку после отключения SMTP и разрешает только отписку', async () => {
    prefs.emailStatus = 'unavailable';
    prefs.channels = { comment: { inApp: false, telegram: false, browser: false, email: true } };
    await mount();
    expect(isChecked(checkbox('Почта'))).toBe(true);
    expect(checkbox('Почта').disabled).toBe(false);
    expect(host.textContent).toContain('Почтовые уведомления приостановлены');
    checkbox('Браузер').click(); await flush();
    expect(prefs.channels?.comment?.email).toBe(true);
    checkbox('Почта').click(); await flush();
    expect(prefs.channels?.comment).toEqual({ inApp: false, telegram: false, browser: true, email: false });
    expect(isChecked(checkbox('Почта'))).toBe(false);
    expect(checkbox('Почта').disabled).toBe(true);
    expect(api.requestNotificationEmailCode).not.toHaveBeenCalled();
  });

  it('код запрашивается только по кнопке, после подтверждения подписка остаётся выключенной', async () => {
    prefs.emailStatus = 'unverified';
    await mount();
    expect(checkbox('Почта').disabled).toBe(true);
    expect(api.requestNotificationEmailCode).not.toHaveBeenCalled();
    button('Отправить код на почту').click(); await flush();
    expect(api.requestNotificationEmailCode).toHaveBeenCalledOnce();
    const code = host.querySelector<HTMLInputElement>('[aria-label="Код из письма"]')!;
    code.value = 'b'.repeat(24); code.dispatchEvent(new Event('input'));
    await nextTick();
    prefs.emailStatus = 'verified';
    button('Подтвердить адрес').click(); await flush();
    expect(api.verifyNotificationEmail).toHaveBeenCalledWith(code.value);
    expect(checkbox('Почта').disabled).toBe(false);
    expect(isChecked(checkbox('Почта'))).toBe(false);
    expect(api.saveNotificationPrefs).not.toHaveBeenCalled();
  });

  it('ошибка сохранения возвращает прежний флажок и остаётся видимой', async () => {
    await mount();
    api.saveNotificationPrefs.mockRejectedValueOnce(new Error('Ошибка сохранения'));
    checkbox('Почта').click(); await flush();
    expect(isChecked(checkbox('Почта'))).toBe(false);
    expect(host.textContent).toContain('Ошибка сохранения');
  });

  it('задаёт ежедневную и еженедельную сводку в выбранное время', async () => {
    await mount();
    expect(host.querySelector('select')).toBeNull();
    const trigger = host.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="Частота сводки"]')!;
    const time = host.querySelector<HTMLInputElement>('[aria-label="Время сводки"]')!;
    expect(trigger.textContent?.trim()).toBe('По выбранным дням');
    await pickFrequency('Ежедневно');
    time.value = '17:35'; time.dispatchEvent(new Event('input'));
    await nextTick();
    button('Сохранить расписание').click(); await flush();
    expect(api.saveNotificationPrefs).toHaveBeenCalledWith({ digestTime: '17:35', digestDays: [1, 2, 3, 4, 5, 6, 7] });
    await pickFrequency('Еженедельно');
    button('Пт').click(); await nextTick();
    button('Сохранить расписание').click(); await flush();
    expect(api.saveNotificationPrefs).toHaveBeenLastCalledWith({ digestTime: '17:35', digestDays: [5] });
  });

  it('показывает типы уведомлений базы знаний в матрице заранее без непрочитанных и сохраняет их каналы (#476)', async () => {
    await mount();
    const kbLabels = [
      ['kb_ack_requested', 'Ознакомление со статьёй БЗ'],
      ['kb_review_due', 'Проверка статьи БЗ'],
      ['kb_article_requested', 'Запрос статьи в БЗ'],
      ['kb_article_outdated', 'Статья БЗ устарела'],
    ] as const;

    for (const [, label] of kbLabels) {
      expect(checkbox('В приложении', label)).not.toBeNull();
      expect(checkbox('Telegram', label)).not.toBeNull();
      expect(checkbox('Почта', label)).not.toBeNull();
    }

    checkbox('Почта', 'Ознакомление со статьёй БЗ').click(); await flush();
    expect(prefs.channels?.kb_ack_requested).toEqual({ inApp: true, telegram: true, browser: false, email: true });

    checkbox('Telegram', 'Проверка статьи БЗ').click(); await flush();
    expect(prefs.channels?.kb_review_due).toEqual({ inApp: true, telegram: false, browser: false, email: false });

    checkbox('В приложении', 'Запрос статьи в БЗ').click(); await flush();
    expect(prefs.channels?.kb_article_requested).toEqual({ inApp: false, telegram: true, browser: false, email: false });
  });
});
