// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
vi.mock('../auth', async () => ({
  currentUser: (await import('vue')).ref(null), token: (await import('vue')).ref(null), applyOwnProfileChange: vi.fn(),
}));
vi.mock('./user-profile-api', () => ({ userProfileApi: { get: vi.fn(), update: vi.fn() } }));
vi.mock('../http', () => ({ req: vi.fn(), HttpError: class extends Error {} }));
vi.mock('../holidays/HolidayPreview.vue', () => ({ default: { render: () => null } }));
vi.mock('@/components/ui/sonner', () => ({ toast: { success: vi.fn() } }));
vi.mock('@/components/ui/dialog', async () => {
  const { defineComponent, h } = await import('vue');
  const slot = defineComponent({ setup: (_, { slots }) => () => h('div', slots.default?.()) });
  return { Dialog: slot, DialogContent: slot, DialogHeader: slot, DialogTitle: slot, DialogDescription: slot, DialogFooter: slot };
});
vi.mock('./AvatarEditor.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return { default: defineComponent({ props: ['userId', 'name', 'avatarUrl', 'avatarVersion', 'disabled'], emits: ['pending', 'busy', 'changed'], setup: (props, { emit }) => () => h('div', {
    'data-avatar-user': props.userId, 'data-avatar-name': props.name, 'data-avatar-url': props.avatarUrl,
    'data-avatar-version': props.avatarVersion, 'data-avatar-disabled': String(props.disabled),
  }, [
    h('button', { type: 'button', 'data-avatar-pending': '', onClick: () => emit('pending', true) }, 'Выбрать фото'),
    h('button', { type: 'button', 'data-avatar-cancel': '', onClick: () => emit('pending', false) }, 'Отменить выбор'),
    h('button', { type: 'button', 'data-avatar-changed': '', onClick: () => emit('changed', { userId: props.userId, avatarUrl: '/api/users/1/avatar?new', avatarVersion: 5 }) }, 'Фото сохранено'),
  ]) }) };
});
import { applyOwnProfileChange, currentUser, token } from '../auth';
import { createTheme, presets } from '../holidays/calendar';
import { holidayState } from '../holidays/state';
import { req } from '../http';
import { userProfileApi, type OwnProfile } from './user-profile-api';
import MyProfileDialog from './MyProfileDialog.vue';

const original: OwnProfile = {
  id: 1, login: 'anna', name: 'Анна', surname: 'Петрова', email: 'anna@example.com', description: 'Продажи',
  phone: '', jobTitle: '', department: '', avatarDisplaySize: 'normal', avatarUrl: null, avatarVersion: 1,
};
let app: App | undefined;
let host: HTMLDivElement;
const close = vi.fn();
const showProfile = vi.fn();
const flush = async () => { await new Promise((done) => setTimeout(done, 0)); await nextTick(); };
function mount(initialHoliday = false) { app = createApp(MyProfileDialog, { initialHoliday, onClose: close, onProfile: showProfile }); app.mount(host); }
function button(label: string) { return Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent?.trim() === label)!; }
function field(id: string) { return host.querySelector<HTMLInputElement | HTMLTextAreaElement>(`#${id}`)!; }
async function input(id: string, value: string) { const el = field(id); el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); await nextTick(); }
beforeEach(() => {
  vi.clearAllMocks(); currentUser.value = { id: 1, login: 'anna', name: 'Анна Петрова', role: 'member', avatarVersion: 1, avatarUrl: null }; token.value = 'session-one';
  vi.mocked(userProfileApi.get).mockResolvedValue({ ...original });
  vi.mocked(userProfileApi.update).mockImplementation(async (body) => {
    const { currentPassword: _pw, ...rest } = body;
    return { ...original, ...rest };
  });
  vi.mocked(applyOwnProfileChange).mockReturnValue(true);
  host = document.createElement('div'); document.body.append(host);
});
afterEach(() => { app?.unmount(); app = undefined; host.remove(); holidayState.value = null; });

describe('праздничное оформление в профиле', () => {
  const active = { ...createTheme(presets[0], '2026-12-15'), enabled: true };
  beforeEach(() => {
    holidayState.value = {
      active, today: '2026-12-15', timeZone: 'Asia/Yakutsk', canManage: false, themes: [], revision: 0,
      preferences: { ...active.defaults, mode: 'off' }, badges: {}, welcomeSeen: true,
    };
  });

  it('из уведомления открывает только личное оформление и закрывает его после сброса', async () => {
    mount(true); await flush();
    expect(userProfileApi.get).not.toHaveBeenCalled();
    expect(host.querySelector('#mp-name')).toBeNull();
    expect(host.textContent).toContain('Праздничное оформление');
    expect(host.textContent).not.toContain('Название праздника');
    expect(button('Без украшений').getAttribute('aria-pressed')).toBe('true');
    vi.mocked(req).mockResolvedValueOnce({ ...holidayState.value, preferences: null });
    button('Как в организации').click(); await flush();
    expect(req).toHaveBeenCalledWith('/api/holidays/me', {
      method: 'PUT', body: JSON.stringify({ themeId: active.id, preferences: null }),
    });
    expect(close).toHaveBeenCalledOnce();
  });

  it('возвращает в профиль и сохраняет незаписанные данные при переходах', async () => {
    mount(true); await flush();
    button('Мой профиль').click(); await flush();
    expect(showProfile).toHaveBeenCalledOnce();
    await input('mp-name', 'Мария');
    const open = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('Праздничное оформление'))!;
    host.querySelector<HTMLButtonElement>('[data-avatar-pending]')!.click(); await nextTick();
    expect(open.disabled).toBe(true);
    host.querySelector<HTMLButtonElement>('[data-avatar-cancel]')!.click(); await nextTick();
    open.click(); await flush();
    button('Отмена').click(); await flush();
    expect(field('mp-name').value).toBe('Мария');
    expect(userProfileApi.get).toHaveBeenCalledOnce();
    expect(close).not.toHaveBeenCalled();
  });
});

describe('редактирование собственного профиля', () => {
  it('загрузка и ошибка скрывают пустые поля и позволяют повторить чтение', async () => {
    let reject!: (error: Error) => void;
    vi.mocked(userProfileApi.get).mockImplementationOnce(() => new Promise((_done, fail) => { reject = fail; }));
    mount(); await nextTick();
    expect(host.textContent).toContain('Загружаем профиль'); expect(host.querySelector('#mp-name')).toBeNull();
    expect(button('Сохранить данные').disabled).toBe(true);
    reject(new Error('Нет связи')); await flush();
    expect(host.textContent).toContain('Нет связи'); expect(host.querySelector('#mp-name')).toBeNull();
    button('Повторить загрузку').click(); await flush();
    expect(field('mp-name').value).toBe('Анна'); expect(field('mp-surname').value).toBe('Петрова');
    expect((field('mp-login') as HTMLInputElement).readOnly).toBe(true);
  });

  it('сохраняет личные данные, при смене e-mail требует текущий пароль и очищает его после сохранения', async () => {
    mount(); await flush();
    expect(host.querySelector('select')).toBeNull(); expect(button('Сохранить данные').disabled).toBe(true);
    expect(host.querySelector('#mp-current-password')).toBeNull();
    await input('mp-name', '  Мария '); await input('mp-surname', ' Иванова '); await input('mp-email', ' maria@example.com '); await input('mp-description', ' Поддержка ');
    expect(host.querySelector('[data-avatar-name]')?.getAttribute('data-avatar-name')).toBe('Мария Иванова');
    expect(host.querySelector('#mp-current-password')).not.toBeNull();
    expect(button('Сохранить данные').disabled).toBe(true);
    await input('mp-current-password', 'my-secret-pass');
    expect(button('Сохранить данные').disabled).toBe(false);
    button('Сохранить данные').click(); await flush();
    expect(userProfileApi.update).toHaveBeenCalledWith({
      name: 'Мария', surname: 'Иванова', email: 'maria@example.com', description: 'Поддержка',
      currentPassword: 'my-secret-pass',
    }, expect.any(AbortSignal));
    expect(applyOwnProfileChange).toHaveBeenCalledWith({ ...original, name: 'Мария', surname: 'Иванова', email: 'maria@example.com', description: 'Поддержка' }, 'session-one');
    expect(host.textContent).toContain('Данные профиля сохранены');
    expect(host.querySelector('#mp-current-password')).toBeNull();
    expect(button('Сохранить данные').disabled).toBe(true);
  });

  it('проверяет имя и e-mail до отправки, а пустой адрес сохраняет как null с текущим паролем', async () => {
    mount(); await flush(); await input('mp-name', ' ');
    expect(button('Сохранить данные').disabled).toBe(true); expect(host.textContent).toContain('Укажите имя');
    await input('mp-name', 'Анна'); await input('mp-email', 'не-адрес');
    expect(button('Сохранить данные').disabled).toBe(true); expect(host.textContent).toContain('Проверьте адрес');
    await input('mp-email', ' ');
    expect(host.querySelector('#mp-current-password')).not.toBeNull();
    await input('mp-current-password', 'my-secret-pass');
    button('Сохранить данные').click(); await flush();
    expect(userProfileApi.update).toHaveBeenCalledWith({
      email: null, currentPassword: 'my-secret-pass',
    }, expect.any(AbortSignal));
  });

  it('сохраняет рабочий телефон, должность и отдел без запроса текущего пароля и без настройки размера аватара', async () => {
    mount(); await flush();
    expect(host.textContent).toContain('Контакты'); expect(host.textContent).toContain('О себе');
    expect(host.textContent).not.toContain('Отображение'); expect(host.textContent).not.toContain('размер аватаров');
    expect(host.querySelector('[data-avatar-size]')).toBeNull(); expect(host.querySelector('input[type=range]')).toBeNull();
    await input('mp-phone', ' +7 999 123-45-67 '); await input('mp-job-title', ' Инженер '); await input('mp-department', ' Поддержка ');
    expect(host.querySelector('#mp-current-password')).toBeNull();
    button('Сохранить данные').click(); await flush();
    expect(userProfileApi.update).toHaveBeenCalledWith({
      phone: '+7 999 123-45-67', jobTitle: 'Инженер', department: 'Поддержка',
    }, expect.any(AbortSignal));
    expect(userProfileApi.update).toHaveBeenCalledTimes(1);
    expect(vi.mocked(userProfileApi.update).mock.calls[0]![0]).not.toHaveProperty('name');
    expect(vi.mocked(userProfileApi.update).mock.calls[0]![0]).not.toHaveProperty('email');
    expect(vi.mocked(userProfileApi.update).mock.calls[0]![0]).not.toHaveProperty('avatarDisplaySize');
    expect(vi.mocked(userProfileApi.update).mock.calls[0]![0]).not.toHaveProperty('currentPassword');
    expect(applyOwnProfileChange).toHaveBeenCalledWith(expect.objectContaining({ jobTitle: 'Инженер' }), 'session-one');
  });

  it('#767 · изменение одного поля отправляет только изменённое поле и не затирает параллельные правки администратора', async () => {
    vi.mocked(userProfileApi.update).mockResolvedValueOnce({
      ...original,
      phone: '+7 900 555-44-33',
      jobTitle: 'Руководитель отдела (обновлено админом)',
      email: 'anna.new@example.com',
    });
    mount(); await flush();
    await input('mp-phone', ' +7 900 555-44-33 ');
    button('Сохранить данные').click(); await flush();

    expect(userProfileApi.update).toHaveBeenCalledWith(
      { phone: '+7 900 555-44-33' },
      expect.any(AbortSignal),
    );
    expect(field('mp-job-title').value).toBe('Руководитель отдела (обновлено админом)');
    expect(field('mp-email').value).toBe('anna.new@example.com');
  });

  it('ошибка сохранения оставляет введённые значения для повтора, закрытие не сохраняет их', async () => {
    vi.mocked(userProfileApi.update).mockRejectedValueOnce(new Error('Профиль не сохранён: нет связи'));
    mount(); await flush(); await input('mp-description', 'Новый текст');
    button('Сохранить данные').click(); await flush();
    expect(host.textContent).toContain('Профиль не сохранён: нет связи'); expect(field('mp-description').value).toBe('Новый текст');
    expect(button('Сохранить данные').disabled).toBe(false);
    button('Отмена').click(); await nextTick(); expect(close).toHaveBeenCalledTimes(1); expect(userProfileApi.update).toHaveBeenCalledTimes(1);
  });

  it('незавершённый выбор фото блокирует общее сохранение и не стирает введённые поля', async () => {
    mount(); await flush(); await input('mp-name', 'Мария');
    host.querySelector<HTMLButtonElement>('[data-avatar-pending]')!.click(); await nextTick();
    expect(button('Сохранить данные').disabled).toBe(true); expect(host.textContent).toContain('Сначала сохраните фото');
    host.querySelector<HTMLButtonElement>('[data-avatar-cancel]')!.click(); await nextTick();
    expect(field('mp-name').value).toBe('Мария'); expect(button('Сохранить данные').disabled).toBe(false);
    currentUser.value = { ...currentUser.value!, name: 'Свежая копия из меню', avatarVersion: 5 };
    await flush();
    expect(userProfileApi.get).toHaveBeenCalledTimes(1); expect(field('mp-name').value).toBe('Мария');
  });

  it('более старое фото из ответа сохранения полей не подменяет только что обновлённое', async () => {
    mount(); await flush(); host.querySelector<HTMLButtonElement>('[data-avatar-changed]')!.click(); await nextTick();
    await input('mp-description', 'Новый текст'); button('Сохранить данные').click(); await flush();
    expect(host.querySelector('[data-avatar-version]')?.getAttribute('data-avatar-version')).toBe('5');
    expect(applyOwnProfileChange).toHaveBeenCalledWith(expect.objectContaining({ avatarUrl: '/api/users/1/avatar?new', avatarVersion: 5 }), 'session-one');
  });

  it('поздняя загрузка предыдущей сессии не заполняет карточку другого пользователя', async () => {
    let resolve!: (profile: OwnProfile) => void;
    vi.mocked(userProfileApi.get).mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    mount(); await nextTick();
    currentUser.value = { id: 2, login: 'oleg', name: 'Олег', role: 'member' }; token.value = 'session-two';
    vi.mocked(userProfileApi.get).mockResolvedValue({ ...original, id: 2, login: 'oleg', name: 'Олег', surname: '' }); await flush();
    resolve(original); await flush();
    expect(field('mp-name').value).toBe('Олег'); expect(field('mp-login').value).toBe('oleg');
  });

  it('позднее сохранение после выхода не меняет новую сессию и не возвращает поля', async () => {
    let resolve!: (profile: OwnProfile) => void;
    vi.mocked(userProfileApi.update).mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    mount(); await flush(); await input('mp-description', 'Новый текст'); button('Сохранить данные').click(); await nextTick();
    currentUser.value = null; token.value = null; await nextTick();
    resolve({ ...original, description: 'Новый текст' }); await flush();
    expect(applyOwnProfileChange).not.toHaveBeenCalled(); expect(host.querySelector('#mp-name')).toBeNull();
    expect(host.textContent).toContain('войдите в TeamERP');
  });

  it('показывает селектор языка без нативного <select> и синхронизирует профиль с выбранной локалью', async () => {
    vi.mocked(userProfileApi.get).mockResolvedValueOnce({ ...original, locale: 'en' });
    mount(); await flush();
    expect(host.querySelector('select')).toBeNull();
    const trigger = host.querySelector<HTMLButtonElement>('[data-test="profile-locale-select"]');
    expect(trigger).not.toBeNull();
    expect(trigger?.textContent).toContain('Английский');
    expect(button('Сохранить данные').disabled).toBe(true);
  });
});
