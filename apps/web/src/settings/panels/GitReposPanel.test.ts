// @vitest-environment happy-dom
// Журнал вебхука: сломанные события собраны отдельно и повторяются разом (GitLab #403).
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import type { GitEventRow } from '../../api';

const { gitRepos, gitEvents, retryFailedGitEvents, retryGitEvent, success, error } = vi.hoisted(() => ({
  gitRepos: vi.fn(),
  gitEvents: vi.fn(),
  retryFailedGitEvents: vi.fn(),
  retryGitEvent: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));
vi.mock('../../api', () => ({ api: { gitRepos, gitEvents, retryFailedGitEvents, retryGitEvent } }));
vi.mock('@/components/ui/sonner', () => ({ toast: { success, error } }));
const { default: GitReposPanel } = await import('./GitReposPanel.vue');

const row = (id: number, failed: string | null): GitEventRow => ({
  id, repo: 'team/app', kind: 'issue', name: 'Issue Hook', receivedAt: '2026-12-13T10:00:00Z',
  appliedAt: failed ? null : '2026-12-13T10:00:01Z', attempts: failed ? 5 : 1, error: failed, result: null,
});
let app: App;
let host: HTMLDivElement;
const flush = async (): Promise<void> => { for (let i = 0; i < 4; i += 1) { await new Promise((r) => setTimeout(r, 0)); await nextTick(); } };
const find = <T extends HTMLElement>(name: string): T | null => host.querySelector<T>(`[data-test="${name}"]`);
let broken: GitEventRow[];

beforeEach(async () => {
  vi.clearAllMocks();
  broken = [row(2, 'Проект не найден'), row(1, 'Проект не найден')];
  gitRepos.mockResolvedValue([]);
  gitEvents.mockImplementation(async (_limit: number, failed = false) => (failed ? broken : [row(90, null)]));
  host = document.createElement('div');
  document.body.append(host);
  app = createApp(GitReposPanel);
  app.mount(host);
  await flush();
});
afterEach(() => { app.unmount(); host.remove(); });

it('сломанных среди последних не видно — их показывает отдельный отбор', async () => {
  expect(host.textContent).not.toContain('Проект не найден');
  expect(find('events-retry-all')).toBeNull();
  expect(find('events-failed')!.textContent).toContain('С ошибкой · 2');
  find('events-failed')!.click();
  await flush();
  expect(host.querySelectorAll('tbody tr')).toHaveLength(2);
  expect(host.textContent).toContain('ошибка (5): Проект не найден');
});

it('«Повторить все» говорит итог и перечитывает журнал', async () => {
  find('events-failed')!.click();
  await flush();
  retryFailedGitEvents.mockImplementation(async () => { broken = []; return { applied: 2, failed: 0, left: 0 }; });
  find('events-retry-all')!.click();
  await flush();
  expect(success).toHaveBeenCalledWith('Обработано: 2. Осталось с ошибкой: 0');
  expect(host.textContent).toContain('Событий с ошибкой нет.');
  expect(find('events-retry-all')).toBeNull();
});

it('кнопка «Повторить» строки блокируется на время запроса и не шлёт повторный дубль (#646)', async () => {
  find('events-failed')!.click();
  await flush();

  let resolveRetry!: (v: { result: string }) => void;
  retryGitEvent.mockImplementationOnce(() => new Promise((resolve) => { resolveRetry = resolve; }));

  const btn = find<HTMLButtonElement>('event-retry-2')!;
  const retryAllBtn = find<HTMLButtonElement>('events-retry-all')!;
  expect(btn.disabled).toBe(false);

  btn.click();
  await nextTick();
  expect(btn.disabled).toBe(true);
  expect(retryAllBtn.disabled).toBe(true);

  // Повторный клик во время выполнения запроса игнорируется.
  btn.click();
  await nextTick();
  expect(retryGitEvent).toHaveBeenCalledTimes(1);
  expect(retryGitEvent).toHaveBeenCalledWith(2);

  broken = [row(1, 'Проект не найден')];
  resolveRetry({ result: 'applied' });
  await flush();

  expect(success).toHaveBeenCalledWith('Событие обработано');
  expect(find('event-retry-2')).toBeNull();
  expect(find<HTMLButtonElement>('events-retry-all')!.disabled).toBe(false);
});

it('показывает ошибку 409 и разблокирует кнопку «Повторить» после отказа сервера (#646)', async () => {
  find('events-failed')!.click();
  await flush();

  retryGitEvent.mockRejectedValueOnce(new Error('Событие уже обработано, сейчас обрабатывается или не найдено'));
  const btn = find<HTMLButtonElement>('event-retry-2')!;
  btn.click();
  await flush();

  expect(error).toHaveBeenCalledWith('Событие уже обработано, сейчас обрабатывается или не найдено');
  expect(btn.disabled).toBe(false);
});
