// @vitest-environment happy-dom
import { createApp, h, nextTick, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ProjectRules from './ProjectRules.vue';

const mocks = vi.hoisted(() => ({ req: vi.fn(), confirm: vi.fn() }));
vi.mock('../http', () => ({ req: mocks.req }));
vi.mock('@/lib/action-help', () => ({ confirmAction: mocks.confirm }));

let host: HTMLDivElement;
let app: App;
const flush = async () => { await nextTick(); await new Promise(resolve => setTimeout(resolve, 0)); await nextTick(); };
const button = (text: string) => [...host.querySelectorAll('button')].find(item => item.textContent?.trim() === text)!;
const select = async (control: string, value: string) => {
  const input = host.querySelector<HTMLSelectElement>(`[data-test="project-rule-${control}"]`)!;
  input.value = value;
  input.dispatchEvent(new Event('change'));
  await flush();
};
const fill = (selector: string, value: string) => {
  const input = host.querySelector<HTMLInputElement>(selector)!;
  input.value = value;
  input.dispatchEvent(new Event('input'));
};
const saved = {
  id: 8, name: 'Проверка', active: true,
  trigger: { type: 'record_event', projectId: 5, objectTypeKey: 'task', event: 'created' },
  steps: [{ id: 'action', type: 'notify', config: { text: 'Есть задача' } }],
};

beforeEach(async () => {
  vi.resetAllMocks();
  host = document.createElement('div'); document.body.append(host);
  mocks.req.mockResolvedValueOnce([saved]);
  app = createApp({ render: () => h(ProjectRules, { projectId: 5 }) });
  app.mount(host); await flush();
});
afterEach(() => { app.unmount(); host.remove(); });

describe('правила проекта #353', () => {
  it('передаёт проект в конструкторе и журнале с пагинацией', async () => {
    expect(mocks.req).toHaveBeenCalledWith('/api/workflows?projectId=5');
    const run = { id: 42, workflowId: 8, status: 'success', stepLog: [], startedAt: '2026-01-03T11:00:00Z' };
    mocks.req.mockResolvedValueOnce({ data: [run], meta: { total: 2 } });
    button('Журнал').click(); await flush();
    expect(mocks.req).toHaveBeenLastCalledWith('/api/workflows/8/runs?projectId=5&limit=30&offset=0');
    expect(host.textContent).toContain('Запуск #42');
    mocks.req.mockResolvedValueOnce({ data: [{ ...run, id: 41 }], meta: { total: 2 } });
    button('Ещё').click(); await flush();
    expect(mocks.req).toHaveBeenLastCalledWith('/api/workflows/8/runs?projectId=5&limit=30&offset=1');
    expect(host.textContent).toContain('Запуск #41');
  });
  it('сохраняет изменение поля по расписанию с явным номером задачи', async () => {
    button('Новое правило').click(); await flush();
    await select('event', 'schedule');
    await select('action', 'set_field');
    fill('input[maxlength="200"]', 'Приоритет');
    fill('input[type="number"]', '22'); await flush();
    mocks.req.mockResolvedValueOnce(saved);
    host.querySelector('form')!.dispatchEvent(new Event('submit')); await flush();
    const [url, options] = mocks.req.mock.calls.at(-1)!;
    expect(url).toBe('/api/workflows?projectId=5');
    expect(options.method).toBe('POST');
    expect(JSON.parse(options.body)).toMatchObject({
      name: 'Приоритет', trigger: { type: 'schedule', projectId: 5, targetTaskId: 22, cron: '0 9 * * *' },
      steps: [{ type: 'set_field', config: { fieldKey: 'priority', value: '2' } }],
    });
  });
  it('редактирует только правило проекта и требует подтверждения удаления', async () => {
    button('Изменить').click(); await flush();
    await select('event', 'field_changed');
    mocks.req.mockResolvedValueOnce(saved);
    host.querySelector('form')!.dispatchEvent(new Event('submit')); await flush();
    const [url, options] = mocks.req.mock.calls.at(-1)!;
    expect(url).toBe('/api/workflows/8?projectId=5');
    expect(options.method).toBe('PATCH');
    expect(JSON.parse(options.body).trigger).toMatchObject({ event: 'field_changed', fieldKey: 'severity', projectId: 5 });
    mocks.confirm.mockResolvedValueOnce(false);
    button('Удалить').click(); await flush();
    expect(mocks.req).toHaveBeenCalledTimes(2);
    mocks.confirm.mockResolvedValueOnce(true);
    button('Удалить').click(); await flush();
    expect(mocks.req).toHaveBeenLastCalledWith('/api/workflows/8?projectId=5', { method: 'DELETE' });
  });
});
