// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { createApp } from 'vue';
import RecordsView from '../RecordsView.vue';

const api = vi.hoisted(() => ({
  objectType: vi.fn(), searchRecords: vi.fn(), recordCounts: vi.fn(), createRecord: vi.fn(),
  teams: vi.fn(), users: vi.fn(), dadataConfigured: vi.fn(), recordsBatch: vi.fn(),
}));
vi.mock('../api', () => ({ api }));
vi.mock('../auth', () => ({ currentUser: { value: { id: 1, role: 'member', name: 'Ирина' } } }));
vi.mock('../channels/use-call-back', () => ({ useCallBack: () => ({ availability: { value: { available: false } } }) }));

it('переход из финансов заполняет только название в штатном диалоге и не создаёт задачу', async () => {
  api.objectType.mockResolvedValue({ key: 'task', name: 'Задачи', fields: [], statuses: [] });
  api.searchRecords.mockResolvedValue({ data: [], meta: { total: 0, page: 1, limit: 200 } });
  api.recordCounts.mockResolvedValue({ total: 0, counts: {} });
  api.teams.mockResolvedValue([]);
  api.users.mockResolvedValue([]);
  api.dadataConfigured.mockResolvedValue({ configured: false });
  const title = 'Проверить договор · окт 2025';
  const opened = vi.fn();
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp(RecordsView, { objectTypeKey: 'task', taskDraftTitle: title, onDraftOpened: opened });
  try {
    app.mount(host);
    await vi.waitFor(() => expect(document.querySelector<HTMLInputElement>('#create-field-title')?.value).toBe(title), { timeout: 5000 });
    expect(opened).toHaveBeenCalledTimes(1);
    expect(api.createRecord).not.toHaveBeenCalled();
  } finally { app.unmount(); host.remove(); }
});
