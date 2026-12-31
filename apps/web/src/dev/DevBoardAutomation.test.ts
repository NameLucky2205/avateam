// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';
import DevBoardAutomation from './DevBoardAutomation.vue';
import type { Board } from '../api';

/**
 * Диалог «Автоматизация» доски: правило автопереноса (жучок №75, задача №60669)
 * и правила авто-архива выполненных / авто-отмены без движения (GitLab #159).
 */
const { update, taskSettingsRequest, success, error } = vi.hoisted(() => ({
  update: vi.fn(),
  taskSettingsRequest: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));
vi.mock('../api', () => ({ api: { boards: { update } } }));
vi.mock('../auth', () => ({ currentUser: { value: { userId: 7, role: 'owner', isStaff: true } } }));
const projectRequest = vi.hoisted(() => vi.fn());
vi.mock('../http', () => ({ req: projectRequest }));
vi.mock('../tasks/task-settings-api', () => ({ taskSettingsRequest }));
vi.mock('@/components/ui/sonner', () => ({ toast: { success, error } }));

const board = (over: Partial<Board> = {}): Board => ({
  id: 9, projectId: null, projectName: null, name: 'Релиз', kind: 'standard', startsOn: null, endsOn: null,
  goal: null, position: 0, closedAt: null, moveOnStatus: false, cardCount: 0, totalCount: 0, columns: [], ...over,
} as Board);

let app: App;
let host: HTMLDivElement;
let updated: ReturnType<typeof vi.fn<(board: Board) => void>>;
const flush = async () => { await nextTick(); await new Promise((r) => setTimeout(r, 0)); await nextTick(); };
const dialog = () => document.querySelector<HTMLElement>('[role=dialog]')!;
const toggle = () => dialog().querySelector<HTMLButtonElement>('#ba-move')!;
const button = (text: string) => [...dialog().querySelectorAll<HTMLButtonElement>('button')]
  .find((b) => b.textContent?.trim() === text)!;

function mount(b: Board): void {
  updated = vi.fn<(board: Board) => void>();
  app = createApp(defineComponent({ setup: () => () => h(DevBoardAutomation, {
    open: true, board: b, onUpdated: updated,
  }) }));
  host = document.createElement('div'); document.body.append(host); app.mount(host);
}

beforeEach(() => {
  vi.resetAllMocks();
  update.mockImplementation(async (id: number, body: { moveOnStatus: boolean }) => board({ id, ...body }));
  taskSettingsRequest.mockResolvedValue({ autoArchiveDays: null, autoCancelDays: null });
});
afterEach(() => { app?.unmount(); host?.remove(); });

describe('автоматизация доски', () => {
  it('открывает конструктор для проекта доски и не смешивает его с настройками доски', async () => {
    projectRequest.mockResolvedValue([]);
    mount(board({ projectId: 12, projectName: 'Кабинет' })); await flush();
    button('Правила проекта и журнал').click(); await flush();
    expect(dialog().textContent).toContain('Кабинет');
    await vi.waitFor(() => expect(projectRequest).toHaveBeenCalledWith('/api/workflows?projectId=12'));
    expect(dialog().textContent).toContain('Новое правило');
    expect(dialog().querySelector('[data-test="ba-save"]')).toBeNull();
    button('К настройкам доски').click(); await flush();
    expect(toggle()).toBeTruthy();
    expect(update).not.toHaveBeenCalled();
  });
  it('показывает правило и его текущее состояние', async () => {
    mount(board({ moveOnStatus: false })); await flush();
    expect(dialog().textContent).toContain('Переносить карточку в колонку статуса при смене статуса задачи');
    expect(toggle().getAttribute('aria-checked')).toBe('false');
    expect(dialog().querySelector('[data-test="ba-project"]')).toBeNull();
  });

  it('включение сохраняется через PATCH доски только флагом', async () => {
    mount(board({ moveOnStatus: false })); await flush();
    toggle().click(); await nextTick();
    expect(toggle().getAttribute('aria-checked')).toBe('true');
    button('Сохранить').click(); await flush();
    expect(update).toHaveBeenCalledWith(9, { moveOnStatus: true });
    expect(updated).toHaveBeenCalledWith(expect.objectContaining({ id: 9, moveOnStatus: true }));
  });

  it('выключение на доске со включённым переносом', async () => {
    mount(board({ moveOnStatus: true })); await flush();
    expect(toggle().getAttribute('aria-checked')).toBe('true');
    toggle().click(); await nextTick();
    button('Сохранить').click(); await flush();
    expect(update).toHaveBeenCalledWith(9, { moveOnStatus: false });
  });

  it('ошибка сохранения — сообщение, диалог не закрывается', async () => {
    update.mockRejectedValueOnce(new Error('Доска не найдена или уже закрыта'));
    mount(board()); await flush();
    button('Сохранить').click(); await flush();
    expect(error).toHaveBeenCalledWith('Доска не найдена или уже закрыта');
    expect(updated).not.toHaveBeenCalled();
  });

  it('#159: загружает правила авто-архива/авто-отмены и сохраняет обновлённые дни', async () => {
    taskSettingsRequest
      .mockResolvedValueOnce({ autoArchiveDays: 14, autoCancelDays: null })
      .mockResolvedValueOnce({ autoArchiveDays: 21, autoCancelDays: 45 });

    mount(board({ id: 42, moveOnStatus: false })); await flush();

    expect(taskSettingsRequest).toHaveBeenCalledWith('boards/42/stale-automation');
    const archiveInput = dialog().querySelector<HTMLInputElement>('[data-test="ba-auto-archive-days"]')!;
    expect(archiveInput).not.toBeNull();
    expect(dialog().querySelector('[data-test="ba-auto-cancel-days"]')).toBeNull();

    archiveInput.value = '21';
    archiveInput.dispatchEvent(new Event('input', { bubbles: true }));

    dialog().querySelector<HTMLButtonElement>('[data-test="ba-auto-cancel-toggle"]')!.click();
    await flush();

    const cancelInput = dialog().querySelector<HTMLInputElement>('[data-test="ba-auto-cancel-days"]')!;
    cancelInput.value = '45';
    cancelInput.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();

    dialog().querySelector<HTMLButtonElement>('[data-test="ba-save"]')!.click();
    await flush();

    expect(update).toHaveBeenCalledWith(42, { moveOnStatus: false });
    expect(taskSettingsRequest).toHaveBeenCalledWith('boards/42/stale-automation', 'PUT', {
      autoArchiveDays: 21,
      autoCancelDays: 45,
    });
    expect(updated).toHaveBeenCalledTimes(1);
  });

  it('#159: валидирует диапазон дней 1..365 перед сохранением', async () => {
    taskSettingsRequest.mockResolvedValueOnce({ autoArchiveDays: 14, autoCancelDays: null });

    mount(board({ id: 42 })); await flush();

    const archiveInput = dialog().querySelector<HTMLInputElement>('[data-test="ba-auto-archive-days"]')!;
    archiveInput.value = '400';
    archiveInput.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();

    dialog().querySelector<HTMLButtonElement>('[data-test="ba-save"]')!.click();
    await flush();

    expect(dialog().querySelector('[data-test="ba-rules-error"]')?.textContent).toContain('1 до 365');
    expect(update).not.toHaveBeenCalled();
  });

  it('при ошибке загрузки stale-правил блокирует тумблеры, показывает «Повторить» и не затирает их PUT-ом', async () => {
    taskSettingsRequest.mockRejectedValueOnce(new Error('Сервер недоступен'));

    mount(board({ id: 42, moveOnStatus: false })); await flush();

    expect(dialog().querySelector<HTMLButtonElement>('[data-test="ba-auto-archive-toggle"]')!.disabled).toBe(true);
    expect(dialog().querySelector<HTMLButtonElement>('[data-test="ba-auto-cancel-toggle"]')!.disabled).toBe(true);
    expect(dialog().querySelector('[data-test="ba-rules-retry"]')).not.toBeNull();

    // Сохраняем moveOnStatus — PUT stale-automation НЕ отправляется!
    toggle().click(); await nextTick();
    dialog().querySelector<HTMLButtonElement>('[data-test="ba-save"]')!.click();
    await flush();

    expect(update).toHaveBeenCalledWith(42, { moveOnStatus: true });
    expect(taskSettingsRequest).toHaveBeenCalledTimes(1);
    expect(taskSettingsRequest).not.toHaveBeenCalledWith('boards/42/stale-automation', 'PUT', expect.anything());
  });
});
