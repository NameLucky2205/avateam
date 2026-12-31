// @vitest-environment happy-dom
import { createApp, nextTick } from 'vue';
import { expect, it, vi } from 'vitest';
import ReportsView from './ReportsView.vue';

const { reports, dashboards, deleteReport, confirmAction, toastSuccess } = vi.hoisted(() => ({
  reports: vi.fn(),
  dashboards: vi.fn(),
  deleteReport: vi.fn(),
  confirmAction: vi.fn(),
  toastSuccess: vi.fn(),
}));
vi.mock('../api', () => ({ api: { reports, dashboards, deleteReport, objectTypes: async () => [] } }));
vi.mock('@/lib/action-help', () => ({ confirmAction }));
vi.mock('@/components/ui/sonner', () => ({ toast: { success: toastSuccess, error: vi.fn() } }));
vi.mock('../auth', () => ({ currentUser: { value: null } }));
vi.mock('./ReportBuilder.vue', () => ({ default: {} }));
vi.mock('./DashboardsView.vue', () => ({ default: {} }));
vi.mock('./ReportSubscriptionsDialog.vue', () => ({ default: { render: () => null } }));

it('показывает пустой список отчётов только после успешного повтора', async () => {
  let resolve!: (value: never[]) => void;
  const retry = new Promise<never[]>((done) => { resolve = done; });
  reports.mockRejectedValueOnce(new Error('503')).mockReturnValueOnce(retry);
  const host = document.createElement('div');
  const app = createApp(ReportsView);
  app.mount(host);
  try {
    await vi.waitFor(() => expect(host.querySelector('[role="alert"]')?.textContent).toContain('503'));
    expect(host.textContent).not.toContain('Пока нет сохранённых отчётов');
    expect(host.textContent).not.toContain('Создать первый отчёт');
    host.querySelector<HTMLButtonElement>('[role="alert"] button')!.click();
    await nextTick();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).not.toContain('Создать первый отчёт');
    resolve([]);
    await vi.waitFor(() => expect(host.textContent).toContain('Создать первый отчёт'));
    expect(reports).toHaveBeenCalledTimes(2);
  } finally {
    app.unmount();
  }
});

it('удаляет отчёт через единый структурный confirmAction, как в DashboardsView (C3A-7)', async () => {
  const saved = {
    id: 42,
    name: 'Воронка продаж',
    config: {
      objectTypeKey: 'deal',
      dimension: { kind: 'status' },
      metric: { kind: 'count' },
      chartType: 'bar',
    },
  };
  reports.mockReset();
  deleteReport.mockReset();
  confirmAction.mockReset();
  toastSuccess.mockReset();
  reports.mockResolvedValueOnce([saved]).mockResolvedValueOnce([]);
  deleteReport.mockResolvedValueOnce({ ok: true });
  confirmAction.mockResolvedValueOnce(false).mockResolvedValueOnce(true);

  const host = document.createElement('div');
  const app = createApp(ReportsView);
  app.mount(host);
  try {
    await vi.waitFor(() => expect(host.textContent).toContain('Воронка продаж'));
    const delBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Удалить отчёт"]')!;
    expect(delBtn).toBeTruthy();

    // Отмена не вызывает удаление
    delBtn.click();
    await nextTick();
    expect(confirmAction).toHaveBeenCalledWith(
      'Удалить отчёт «Воронка продаж»?',
      expect.objectContaining({
        effect: expect.any(String),
        scope: expect.any(String),
        undo: expect.any(String),
      }),
      expect.objectContaining({ confirmLabel: 'Удалить', destructive: true }),
    );
    expect(deleteReport).not.toHaveBeenCalled();

    // Подтверждение удаляет и перечитывает список
    delBtn.click();
    await vi.waitFor(() => expect(deleteReport).toHaveBeenCalledWith(42));
    await vi.waitFor(() => expect(host.textContent).toContain('Пока нет сохранённых отчётов'));
    expect(toastSuccess).toHaveBeenCalledWith('Отчёт удалён');
  } finally {
    app.unmount();
  }
});

it('в диалоге «На дашборд» при ошибке 500 от GET /api/dashboards не показывает ложное «Дашбордов пока нет» (#684)', async () => {
  const saved = {
    id: 42,
    name: 'Воронка продаж',
    config: {
      objectTypeKey: 'deal',
      dimension: { kind: 'status' },
      metric: { kind: 'count' },
      chartType: 'bar',
    },
  };
  reports.mockReset();
  dashboards.mockReset();
  reports.mockResolvedValueOnce([saved]);
  dashboards.mockRejectedValueOnce(new Error('Внутренняя ошибка сервера (500)'));

  const host = document.createElement('div');
  document.body.appendChild(host);
  const app = createApp(ReportsView);
  app.mount(host);
  try {
    await vi.waitFor(() => expect(host.textContent).toContain('Воронка продаж'));
    const addBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Добавить на дашборд"]')!;
    addBtn.click();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Внутренняя ошибка сервера (500)'));
    expect(document.body.textContent).not.toContain('Дашбордов пока нет — создайте первый.');
  } finally {
    app.unmount();
    host.remove();
  }
});
