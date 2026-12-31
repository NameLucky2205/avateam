import { describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';

const { settingsApi, saveSettingsApi, auth } = vi.hoisted(() => ({
  settingsApi: vi.fn(),
  saveSettingsApi: vi.fn(),
  auth: {
    token: { value: 'token-a' as string | null },
    currentUser: { value: { id: 1 } as { id: number } | null },
  },
}));

vi.mock('../api', () => ({ api: { mail: { settings: settingsApi, saveSettings: saveSettingsApi } } }));
vi.mock('../auth', () => {
  const token = ref<string | null>('token-a');
  const currentUser = ref<{ id: number } | null>({ id: 1 });
  auth.token = token;
  auth.currentUser = currentUser;
  return { token, currentUser };
});

import { DEFAULT_MAIL_SETTINGS, useMailSettings } from './use-mail-settings';

// Пока настройки ящика не загрузились, окно письма берёт эти значения: тост
// «Остановить» должен жить столько же, сколько письмо ждёт на сервере
// (умолчание сервера — 30 с, решение владельца 19.11.2026).
describe('настройки почты до загрузки', () => {
  it('задержка отправки совпадает с умолчанием сервера — 30 секунд', () => {
    expect(DEFAULT_MAIL_SETTINGS.undoSendSeconds).toBe(30);
  });

  it('сбрасывает настройки, статус загрузки и ошибку при выходе/смене пользователя', async () => {
    const store = useMailSettings();
    settingsApi.mockResolvedValueOnce({ ...DEFAULT_MAIL_SETTINGS, email: 'user1@example.test', signature: 'Подпись 1' });
    await store.ensureLoaded();
    expect(store.loaded.value).toBe(true);
    expect(store.settings.value.email).toBe('user1@example.test');

    auth.token.value = null;
    auth.currentUser.value = null;
    expect(store.loaded.value).toBe(false);
    expect(store.settings.value.email).toBe('');
    expect(store.settings.value.signature).toBe('');
    expect(store.loadError.value).toBeNull();
  });

  it('сбрасывает saving и отбрасывает запоздавшие ответы предыдущего пользователя при переключении сессии (#503)', async () => {
    const store = useMailSettings();
    auth.token.value = 'token-user-a';
    auth.currentUser.value = { id: 10 };

    let resolveSave!: (v: typeof DEFAULT_MAIL_SETTINGS) => void;
    saveSettingsApi.mockReturnValueOnce(new Promise((resolve) => { resolveSave = resolve; }));
    const savingPromise = store.save({ signature: 'Подпись А', defaultBrand: 'primary' });
    expect(store.saving.value).toBe(true);

    // Смена пользователя без перезагрузки страницы, пока save() ещё идёт.
    auth.token.value = 'token-user-b';
    auth.currentUser.value = { id: 20 };
    expect(store.saving.value).toBe(false);
    expect(store.loaded.value).toBe(false);
    expect(store.settings.value.signature).toBe('');
    expect(store.settings.value.defaultBrand).toBeNull();

    // Запоздавший ответ пользователя А не перезаписывает стор пользователя Б.
    resolveSave({ ...DEFAULT_MAIL_SETTINGS, email: 'a@example.test', signature: 'Подпись А', defaultBrand: 'primary' });
    await savingPromise;
    expect(store.loaded.value).toBe(false);
    expect(store.settings.value.signature).toBe('');
    expect(store.settings.value.email).toBe('');
  });
});
