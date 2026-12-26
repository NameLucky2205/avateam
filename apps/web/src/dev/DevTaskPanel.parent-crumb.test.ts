// @vitest-environment happy-dom
// Жучок №240: из подзадачи к родителю возвращаются по пути над заголовком.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import DevTaskPanel from './DevTaskPanel.vue';

const record = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock('../api', () => ({ api: {
  record: vi.fn(async () => record.value),
  recordChildren: vi.fn().mockResolvedValue([]), recordAttachments: vi.fn().mockResolvedValue([]),
  recordChanges: vi.fn().mockResolvedValue([]), recordTokens: vi.fn().mockResolvedValue(null),
  recordGit: vi.fn().mockResolvedValue(null),
  users: vi.fn().mockResolvedValue([]), boards: { list: vi.fn().mockResolvedValue([]) },
} }));
vi.mock('../auth', () => ({ currentUser: { value: { id: 1, role: 'admin' } } }));
vi.mock('../tags', () => ({ tagStyle: () => ({}) }));
vi.mock('../time/TimeSpentCard.vue', () => ({ default: { template: '<div />' } }));
vi.mock('../records/RecordPageEditor.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/components/ui/sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

let app: App; let host: HTMLDivElement;
const base = { id: 60656, title: 'Подзадача', data: {}, actions: [], assignees: [], statusKey: 'new', placements: [] };
const flush = async () => { await new Promise((r) => setTimeout(r, 0)); await nextTick(); };
async function mount(onOpen: (id: number) => void) {
  host = document.createElement('div'); document.body.append(host);
  app = createApp({ render: () => h(DevTaskPanel, { recordId: 60656, onOpenRecord: onOpen }) });
  app.mount(host); await flush();
}
afterEach(() => { app?.unmount(); host?.remove(); });

describe('путь к родителю в карточке разработки', () => {
  it('у подзадачи над заголовком — название родителя, щелчок открывает его', async () => {
    record.value = { ...base, parentId: 60001, parentTitle: 'Большая задача' };
    const opened: number[] = [];
    await mount((id) => opened.push(id));
    const crumb = host.querySelector<HTMLButtonElement>('[data-test="parent-crumb"]')!;
    expect(crumb.textContent?.trim()).toBe('Большая задача');
    crumb.click();
    expect(opened).toEqual([60001]);
  });

  it('у задачи без родителя пути нет', async () => {
    record.value = { ...base };
    await mount(() => {});
    expect(host.querySelector('[data-test="parent-crumb"]')).toBeNull();
  });
});
