// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, reactive, ref, type App } from 'vue';
import TimeSpentCard from './TimeSpentCard.vue';
import { currentUser } from '../auth';
import { confirmDialogState, resetConfirmDialogs, resolveConfirmDialog } from '../lib/confirm-dialog';
import { runningSince } from './record-timers';

const api = vi.hoisted(() => ({
  recordTime: vi.fn(),
  addTimeFor: vi.fn(),
  updateTime: vi.fn(),
  deleteTime: vi.fn(),
}));
vi.mock('../api', () => ({ api }));
vi.mock('../auth', () => ({ currentUser: ref(null) }));
vi.mock('@/components/ui/sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const view = reactive({ recordId: 31, canLog: true });
const changed = vi.fn();
const first = { userId: 7, recordId: 31 };
const second = { userId: 7, recordId: 32 };
const user = (id: number) => ({ id, name: 'Пользователь', login: 'qa', role: 'member' as const });
const start = () => host.querySelector<HTMLButtonElement>('button[title="Засечь время"]');
const stop = () => host.querySelector<HTMLButtonElement>('button[title^="Остановить"]');
const legacy = () => [...host.querySelectorAll('button')].find(button => button.textContent?.includes('Восстановить прежний'));
const flush = async () => { await new Promise(resolve => setTimeout(resolve, 0)); await nextTick(); };
const answer = async (ok: boolean) => { resolveConfirmDialog(ok); await flush(); };

let app: App;
let host: HTMLDivElement;
function mount() {
  app = createApp(defineComponent({ setup: () => () => h(TimeSpentCard, { ...view, onChanged: changed }) }));
  app.mount(host);
}

beforeEach(async () => {
  vi.clearAllMocks();
  localStorage.clear();
  api.recordTime.mockResolvedValue({ entries: [], byUser: [], totalMinutes: 0 });
  api.addTimeFor.mockResolvedValue({});
  api.updateTime.mockResolvedValue({});
  api.deleteTime.mockResolvedValue({});
  currentUser.value = user(7);
  Object.assign(view, { recordId: 31, canLog: true });
  host = document.createElement('div');
  document.body.append(host);
  mount(); await flush();
});
afterEach(() => {
  app.unmount(); host.remove();
  resetConfirmDialogs();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('предупреждение о параллельных таймерах #86', () => {
  it('своя остановка обновляет итог только один раз', async () => {
    start()!.click(); await flush();
    api.recordTime.mockResolvedValueOnce({ entries: [], byUser: [], totalMinutes: 1 });
    stop()!.click(); await flush();
    expect(api.addTimeFor).toHaveBeenCalledTimes(1);
    expect(api.recordTime).toHaveBeenCalledTimes(2);
    expect(changed).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('поздняя первая загрузка не стирает итог из соседней вкладки', async () => {
    let finish!: () => void;
    api.recordTime.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ entries: [], byUser: [], totalMinutes: 2 });
    }));
    view.recordId = 32; await flush();
    start()!.click(); await flush();
    api.recordTime.mockResolvedValueOnce({ entries: [], byUser: [], totalMinutes: 9 });
    localStorage.removeItem('avateam.timer.v2.7.32');
    window.dispatchEvent(new Event('focus'));
    await flush();
    finish(); await flush();
    expect(host.textContent).toContain('9 мин');
    expect(changed).toHaveBeenCalledExactlyOnceWith(9);
  });

  it('обновляет итог после остановки в соседней вкладке без повторной записи', async () => {
    const key = 'avateam.timer.v2.7.31';
    start()!.click(); await flush();
    api.recordTime.mockResolvedValueOnce({ entries: [], byUser: [], totalMinutes: 12 });
    localStorage.removeItem(key);
    window.dispatchEvent(new StorageEvent('storage', { key }));
    window.dispatchEvent(new Event('focus'));
    await flush();
    expect(changed).toHaveBeenCalledExactlyOnceWith(12);
    expect(host.textContent).toContain('12 мин');
    expect(api.recordTime).toHaveBeenCalledTimes(2);
    expect(api.addTimeFor).not.toHaveBeenCalled();
  });

  it('не переносит запоздавший итог в другую задачу', async () => {
    const key = 'avateam.timer.v2.7.31';
    start()!.click(); await flush();
    let finish!: () => void;
    api.recordTime.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ entries: [], byUser: [], totalMinutes: 17 });
    }));
    localStorage.removeItem(key);
    window.dispatchEvent(new Event('focus'));
    await flush();
    view.recordId = 32; await flush();
    finish(); await flush();
    expect(host.textContent).not.toContain('17 мин');
    expect(changed).not.toHaveBeenCalled();
  });

  it('спрашивает до запуска, отмена сохраняет первый, согласие оставляет оба таймера', async () => {
    start()!.click(); await flush();
    const at = runningSince(first);
    expect(at).toBeGreaterThan(0);
    expect(confirmDialogState.current).toBeNull();
    view.recordId = 32; await flush();
    start()!.click(); start()!.click(); await flush();
    expect(confirmDialogState.current?.title).toContain('таймер другой задачи');
    expect(confirmDialogState.current?.confirmLabel).toBe('Запустить параллельно');
    expect(confirmDialogState.queue).toHaveLength(0);
    expect(runningSince(second)).toBeNull();
    await answer(false);
    expect(runningSince(first)).toBe(at);
    expect(runningSince(second)).toBeNull();
    start()!.click(); await flush(); await answer(true);
    expect(runningSince(first)).toBe(at);
    expect(runningSince(second)).toBeGreaterThan(0);
    expect(api.addTimeFor).not.toHaveBeenCalled();
    stop()!.click(); await flush();
    expect(api.addTimeFor).toHaveBeenCalledWith(32, expect.objectContaining({ minutes: 1 }));
    expect(runningSince(second)).toBeNull();
    expect(runningSince(first)).toBe(at);
    view.recordId = 31; await flush();
    expect(stop()).not.toBeNull();
  });

  it('не показывает таймеры другого пользователя и не присваивает их после смены сессии', async () => {
    start()!.click(); await flush();
    const at = runningSince(first);
    currentUser.value = user(70); await flush();
    expect(stop()).toBeNull();
    view.recordId = 32; await flush();
    start()!.click(); await flush();
    expect(confirmDialogState.current).toBeNull();
    expect(runningSince({ userId: 70, recordId: 32 })).toBeGreaterThan(0);
    expect(runningSince(first)).toBe(at);
    currentUser.value = null; await flush();
    expect(start()!.disabled).toBe(true);
    expect(stop()).toBeNull();
  });

  it.each(['задачи', 'пользователя', 'прав'])('игнорирует прежнее согласие после смены %s', async mode => {
    start()!.click(); await flush();
    view.recordId = 32; await flush();
    start()!.click(); await flush();
    expect(confirmDialogState.current).not.toBeNull();
    if (mode === 'задачи') view.recordId = 33;
    if (mode === 'пользователя') currentUser.value = user(8);
    if (mode === 'прав') view.canLog = false;
    await flush(); await answer(true);
    expect(localStorage.length).toBe(1);
    expect(runningSince(first)).not.toBeNull();
    expect(api.addTimeFor).not.toHaveBeenCalled();
  });

  it('учитывает старт и остановку в другой вкладке даже при открытом подтверждении', async () => {
    const key = 'avateam.timer.v2.7.31';
    const at = String(Date.now() - 15000);
    localStorage.setItem('avateam.timer.v2.7.32', at);
    start()!.click(); await flush();
    expect(confirmDialogState.current).not.toBeNull();
    localStorage.setItem(key, at);
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: at }));
    await flush();
    expect(stop()).not.toBeNull();
    await answer(true);
    expect(localStorage.getItem(key)).toBe(at);
    localStorage.removeItem(key);
    window.dispatchEvent(new StorageEvent('storage', { key, oldValue: at }));
    await flush();
    expect(stop()).toBeNull();
    expect(api.addTimeFor).not.toHaveBeenCalled();
  });

  it('повторно проверяет старт перед списанием, пока не пришло событие соседней вкладки', async () => {
    start()!.click(); await flush();
    localStorage.removeItem('avateam.timer.v2.7.31');
    stop()!.click(); await flush();
    expect(api.addTimeFor).not.toHaveBeenCalled();
    expect(start()).not.toBeNull();
  });

  it('оставляет старт на месте до ответа, защищает от повторного списания и сохраняет время при сбое', async () => {
    let fail!: (error: Error) => void;
    api.addTimeFor.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
    start()!.click(); await flush();
    const at = runningSince(first);
    stop()!.click(); await flush();
    expect(api.addTimeFor).toHaveBeenCalledOnce();
    expect(runningSince(first)).toBe(at);
    app.unmount(); mount(); await flush();
    expect(start()).toBeNull();
    stop()!.click(); await flush();
    expect(api.addTimeFor).toHaveBeenCalledOnce();
    fail(new Error('Нет связи')); await flush();
    expect(runningSince(first)).toBe(at);
    expect(stop()).not.toBeNull();
    stop()!.click(); await flush();
    expect(api.addTimeFor).toHaveBeenCalledTimes(2);
    expect(runningSince(first)).toBeNull();
  });

  it('не ставит повторное списание в очередь, пока в другой вкладке остановка уже выполняется', async () => {
    start()!.click(); await flush();
    const at = runningSince(first);
    const request = vi.fn(async (_key: string, _options: LockOptions, callback: LockGrantedCallback<boolean>) => callback(null));
    vi.stubGlobal('navigator', { locks: { request } });
    stop()!.click(); await flush();
    expect(request).toHaveBeenCalledWith('avateam.timer.v2.7.31', { ifAvailable: true }, expect.any(Function));
    expect(api.addTimeFor).not.toHaveBeenCalled();
    expect(runningSince(first)).toBe(at);
    expect(stop()).not.toBeNull();
  });

  it('не стирает более новый запуск при позднем успехе записи в другой вкладке', async () => {
    let done!: () => void;
    api.addTimeFor.mockImplementationOnce(() => new Promise<void>(resolve => { done = resolve; }));
    const key = 'avateam.timer.v2.7.31';
    localStorage.setItem(key, String(Date.now() - 600000));
    window.dispatchEvent(new StorageEvent('storage', { key })); await flush();
    stop()!.click(); await flush();
    const later = Date.now();
    localStorage.setItem(key, String(later));
    done(); await flush();
    expect(runningSince(first)).toBe(later);
    expect(stop()).not.toBeNull();
  });

  it('ровно 24 ч списывает как 1440 минут без предупреждения', async () => {
    const key = 'avateam.timer.v2.7.31';
    localStorage.setItem(key, String(Date.now() - 1440 * 60000));
    window.dispatchEvent(new StorageEvent('storage', { key })); await flush();
    stop()!.click(); await flush();
    expect(confirmDialogState.current).toBeNull();
    expect(api.addTimeFor).toHaveBeenCalledWith(31, expect.objectContaining({ minutes: 1440 }));
    expect(runningSince(first)).toBeNull();
  });

  it('свыше суток оставляет таймер при отмене и останавливает без записи только по согласию', async () => {
    const key = 'avateam.timer.v2.7.31';
    const at = Date.now() - 1441 * 60000;
    localStorage.setItem(key, String(at));
    window.dispatchEvent(new StorageEvent('storage', { key })); await flush();
    expect(stop()!.title).toBe('Остановить без записи');
    stop()!.click(); stop()!.click(); await flush();
    expect(confirmDialogState.current?.confirmLabel).toBe('Остановить без записи');
    expect(confirmDialogState.current?.message).toContain('24 ч 1 мин');
    expect(confirmDialogState.current?.message).toContain('вручную');
    expect(confirmDialogState.queue).toHaveLength(0);
    await answer(false);
    expect(runningSince(first)).toBe(at);
    stop()!.click(); await flush(); await answer(true);
    expect(api.addTimeFor).not.toHaveBeenCalled();
    expect(runningSince(first)).toBeNull();
    expect(start()).not.toBeNull();
    expect(document.activeElement).toBe(host.querySelector('input[aria-label="Сколько времени записать"]'));
  });

  it.each(['задачи', 'запуска'])('не применяет подтверждение остановки свыше суток после смены %s', async mode => {
    const key = 'avateam.timer.v2.7.31';
    const at = Date.now() - 1500 * 60000;
    localStorage.setItem(key, String(at));
    window.dispatchEvent(new StorageEvent('storage', { key })); await flush();
    stop()!.click(); await flush();
    expect(confirmDialogState.current).not.toBeNull();
    const newer = Date.now();
    if (mode === 'задачи') view.recordId = 32;
    else localStorage.setItem(key, String(newer));
    await flush(); await answer(true);
    expect(api.addTimeFor).not.toHaveBeenCalled();
    expect(runningSince(first)).toBe(mode === 'задачи' ? at : newer);
  });

  it('восстанавливает тот же запуск при ошибке записи времени', async () => {
    api.addTimeFor.mockRejectedValueOnce(new Error('Нет связи'));
    start()!.click(); await flush();
    const at = runningSince(first);
    stop()!.click(); await flush();
    expect(stop()).not.toBeNull();
    expect(runningSince(first)).toBe(at);
  });

  it('в приватном режиме сохраняет предупреждение между карточками в одной вкладке', async () => {
    const denied = () => { throw new DOMException('Denied', 'SecurityError'); };
    vi.stubGlobal('localStorage', { getItem: denied, setItem: denied, removeItem: denied, key: denied, length: 1 });
    vi.stubGlobal('navigator', { locks: { request: denied } });
    currentUser.value = user(81); await flush();
    start()!.click(); await flush();
    expect(host.textContent).toContain('только в этой вкладке');
    app.unmount();
    view.recordId = 32;
    mount(); await flush();
    start()!.click(); await flush();
    expect(confirmDialogState.current?.title).toContain('таймер другой задачи');
    await answer(false);
    view.recordId = 31; await flush();
    expect(stop()).not.toBeNull();
    stop()!.click(); await flush();
    expect(start()).not.toBeNull();
  });

  it('не спрашивает о мусоре, будущих метках и чужих ключах', async () => {
    localStorage.setItem('avateam.timer.v2.7.33', 'NaN');
    localStorage.setItem('avateam.timer.v2.7.32', String(Date.now() + 60000));
    localStorage.setItem('avateam.timer.v2.7.legacy', String(Date.now()));
    localStorage.setItem('avateam.timer.v2.70.36', String(Date.now()));
    start()!.click(); await flush();
    expect(confirmDialogState.current).toBeNull();
    expect(stop()).not.toBeNull();
  });
});

describe('таймеры прежней версии без владельца', () => {
  it('предлагает восстановление только на нужной карточке и скрывает время до согласия', async () => {
    const at = String(Date.now() - 300000);
    const old = 'avateam.timer.32';
    localStorage.setItem(old, at);
    window.dispatchEvent(new StorageEvent('storage', { key: old, newValue: at }));
    await flush();
    expect(legacy()).toBeUndefined();
    view.recordId = 32; view.canLog = false; await flush();
    expect(legacy()).toBeUndefined();
    view.canLog = true; await flush();
    expect(stop()).toBeNull();
    expect(host.textContent).not.toContain('05:00');
    legacy()!.click(); await flush();
    expect(confirmDialogState.current?.message).toContain('только если он ваш');
    expect(confirmDialogState.current?.message).not.toContain(at);
    await answer(false);
    expect(localStorage.getItem(old)).toBe(at);
    expect(runningSince(second)).toBeNull();
    legacy()!.click(); await flush(); await answer(true);
    expect(localStorage.getItem(old)).toBeNull();
    expect(runningSince(second)).toBe(Number(at));
    expect(stop()).not.toBeNull();
    expect(api.addTimeFor).not.toHaveBeenCalled();
  });

  it('не присваивает прежний запуск, уже восстановленный в другой вкладке', async () => {
    start()!.click(); await flush();
    const old = 'avateam.timer.32';
    const at = String(Date.now() - 300000);
    localStorage.setItem(old, at);
    view.recordId = 32; await flush();
    legacy()!.click(); await flush();
    expect(confirmDialogState.current?.message).toContain('таймер другой задачи');
    localStorage.removeItem(old);
    localStorage.setItem('avateam.timer.v2.8.32', at);
    await answer(true);
    expect(runningSince(second)).toBeNull();
    expect(runningSince(first)).not.toBeNull();
    expect(localStorage.getItem('avateam.timer.v2.8.32')).toBe(at);
    expect(legacy()).toBeUndefined();
    expect(stop()).toBeNull();
  });

  it('не предлагает восстановление без доступной сводки и не удаляет таймер', async () => {
    const old = 'avateam.timer.32';
    const at = String(Date.now());
    localStorage.setItem(old, at);
    api.recordTime.mockRejectedValueOnce(new Error('Нет доступа'));
    view.recordId = 32; await flush();
    expect(legacy()).toBeUndefined();
    expect(localStorage.getItem(old)).toBe(at);
  });
});

describe('защита от дублей по Enter (#703) и устойчивость к сбою перечитывания (#704)', () => {
  const durationInput = () => host.querySelector<HTMLInputElement>('input[aria-label="Сколько времени записать"]')!;

  it('повторный Enter во время сохранения не создаёт дубликат записи времени (#703)', async () => {
    let finish!: (value: unknown) => void;
    api.addTimeFor.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));

    const input = durationInput();
    input.value = '30';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await nextTick();
    expect(input.disabled).toBe(true);
    // Имитируем быстрый повторный Enter (или удержание клавиши) до ответа сервера.
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();

    expect(api.addTimeFor).toHaveBeenCalledTimes(1);

    finish({ id: 101, recordId: 31, userId: 7, userName: 'Пользователь', minutes: 30, note: '', spentOn: '2026-12-27', createdAt: '2026-12-27T10:00:00Z' });
    await flush();
    expect(input.disabled).toBe(false);
  });

  it('повторный Enter в поле примечания и при правке записи также игнорируется во время сохранения (#703)', async () => {
    let finishAdd!: (value: unknown) => void;
    api.addTimeFor.mockImplementationOnce(() => new Promise((resolve) => { finishAdd = resolve; }));

    const input = durationInput();
    input.value = '45';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const detailsBtn = [...host.querySelectorAll('button')].find((b) => b.getAttribute('title') === 'За какой день и чьё время')!;
    detailsBtn.click();
    await flush();

    const noteInput = host.querySelector<HTMLInputElement>('input[placeholder="За что (необязательно)"]')!;
    noteInput.value = 'Ревью';
    noteInput.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();

    noteInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await nextTick();
    noteInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    expect(api.addTimeFor).toHaveBeenCalledTimes(1);

    api.recordTime.mockResolvedValueOnce({
      entries: [{ id: 102, recordId: 31, userId: 7, userName: 'Пользователь', minutes: 45, note: 'Ревью', spentOn: '2026-12-27', createdAt: '2026-12-27T10:00:00Z', canEdit: true }],
      byUser: [{ userId: 7, name: 'Пользователь', minutes: 45 }],
      totalMinutes: 45,
    });
    finishAdd({});
    await flush();

    const editBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Исправить запись времени"]')!;
    editBtn.click();
    await flush();

    let finishEdit!: (value: unknown) => void;
    api.updateTime.mockImplementationOnce(() => new Promise((resolve) => { finishEdit = resolve; }));
    const editInput = host.querySelector<HTMLInputElement>('input[placeholder="за что"]')!;
    editInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await nextTick();
    editInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    expect(api.updateTime).toHaveBeenCalledTimes(1);

    finishEdit({});
    await flush();
  });

  it('сбой GET после успешного POST не обнуляет итог и передаёт родителю увеличенную сумму (#704)', async () => {
    api.recordTime.mockResolvedValueOnce({
      entries: [{ id: 1, recordId: 31, userId: 7, userName: 'Пользователь', minutes: 60, note: 'Было', spentOn: '2026-12-27', createdAt: '2026-12-27T09:00:00Z', canEdit: true }],
      byUser: [{ userId: 7, name: 'Пользователь', minutes: 60 }],
      totalMinutes: 60,
    });
    view.recordId = 32;
    await flush();
    changed.mockClear();

    api.addTimeFor.mockResolvedValueOnce({
      id: 2, recordId: 32, userId: 7, userName: 'Пользователь', minutes: 30, note: 'Ещё', spentOn: '2026-12-27', createdAt: '2026-12-27T10:00:00Z',
    });
    api.recordTime.mockRejectedValueOnce(new Error('500 GET failed'));

    const input = durationInput();
    input.value = '30';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();

    expect(changed).toHaveBeenCalledExactlyOnceWith(90);
    expect(host.textContent).toContain('1 ч 30 мин');
    expect(host.textContent).not.toContain('—');
  });

  it('сбой GET после успешного POST при отсутствии прежней сводки не эмитит 0 (#704)', async () => {
    api.recordTime.mockRejectedValueOnce(new Error('Initial GET failed'));
    view.recordId = 33;
    await flush();
    changed.mockClear();

    api.addTimeFor.mockResolvedValueOnce({});
    api.recordTime.mockRejectedValueOnce(new Error('Reload GET failed'));

    const input = durationInput();
    input.value = '30';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();

    expect(changed).not.toHaveBeenCalled();
  });

  it('сбой GET после успешных PATCH и DELETE не обнуляет итог в карточке (#704)', async () => {
    api.recordTime.mockResolvedValueOnce({
      entries: [
        { id: 10, recordId: 34, userId: 7, userName: 'Пользователь', minutes: 60, note: 'Первая', spentOn: '2026-12-27', createdAt: '2026-12-27T09:00:00Z', canEdit: true },
        { id: 11, recordId: 34, userId: 7, userName: 'Пользователь', minutes: 30, note: 'Вторая', spentOn: '2026-12-27', createdAt: '2026-12-27T10:00:00Z', canEdit: true },
      ],
      byUser: [{ userId: 7, name: 'Пользователь', minutes: 90 }],
      totalMinutes: 90,
    });
    view.recordId = 34;
    await flush();
    changed.mockClear();

    // Редактирование: 60 -> 45 (итог 90 -> 75), GET падает.
    host.querySelectorAll<HTMLButtonElement>('button[aria-label="Исправить запись времени"]')[0]!.click();
    await flush();
    const editDur = host.querySelector<HTMLInputElement>('input[placeholder="1ч 30м"]:not([aria-label])')!;
    editDur.value = '45';
    editDur.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();

    api.updateTime.mockResolvedValueOnce({});
    api.recordTime.mockRejectedValueOnce(new Error('500 GET after PATCH'));
    editDur.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();

    expect(changed).toHaveBeenLastCalledWith(75);
    expect(host.textContent).toContain('1 ч 15 мин');

    // Удаление второй записи (30 мин): итог 75 -> 45, GET падает.
    changed.mockClear();
    api.deleteTime.mockResolvedValueOnce({});
    api.recordTime.mockRejectedValueOnce(new Error('500 GET after DELETE'));
    host.querySelectorAll<HTMLButtonElement>('button[aria-label="Удалить запись времени"]')[1]!.click();
    await flush();
    await answer(true);

    expect(changed).toHaveBeenCalledExactlyOnceWith(45);
    expect(host.textContent).toContain('45 мин');
  });
});
