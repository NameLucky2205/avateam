// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import TaskRecurrenceEditor from './TaskRecurrenceEditor.vue';

const mocks = vi.hoisted(() => ({
  updateRecord: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));

vi.mock('../api', () => ({ api: { updateRecord: mocks.updateRecord } }));
vi.mock('@/components/ui/sonner', () => ({ toast: { success: mocks.success, error: mocks.error } }));

let app: App;
let host: HTMLDivElement;

async function mountEditor(value: unknown) {
  host = document.createElement('div');
  document.body.appendChild(host);
  app = createApp(TaskRecurrenceEditor, { recordId: 10, value });
  app.mount(host);
  await nextTick();
}

afterEach(() => {
  app.unmount();
  host.remove();
  vi.resetAllMocks();
});

describe('TaskRecurrenceEditor (#531)', () => {
  it('при включённом fromCompletion оставляет monthDay пустым и показывает точную подпись', async () => {
    mocks.updateRecord.mockResolvedValue({ id: 10 });
    await mountEditor({ freq: 'monthly', interval: 1, fromCompletion: true });

    expect(host.textContent).toContain('Число месяца (пусто — как у даты завершения)');
    const saveBtn = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Сохранить повтор'))!;
    saveBtn.click();
    await nextTick();

    expect(mocks.updateRecord).toHaveBeenCalledWith(10, {
      data: { recurrence: { freq: 'monthly', interval: 1, fromCompletion: true } },
    });
  });

  it('без fromCompletion показывает подпись про исходный срок', async () => {
    await mountEditor({ freq: 'monthly', interval: 1 });
    expect(host.textContent).toContain('Число месяца (пусто — как у исходного срока)');
  });
});
