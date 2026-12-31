// @vitest-environment happy-dom
import { createApp, nextTick } from 'vue';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import DashboardsView from './DashboardsView.vue';

const { dashboards } = vi.hoisted(() => ({
  dashboards: vi.fn(),
}));

vi.mock('../api', () => ({
  api: {
    dashboards,
    createDashboard: vi.fn(),
    deleteDashboard: vi.fn(),
    renameDashboard: vi.fn(),
    removeDashboardItem: vi.fn(),
    setDashboardItemWidth: vi.fn(),
  },
}));
vi.mock('../overview/DashboardChartCard.vue', () => ({ default: { render: () => null } }));
vi.mock('@/lib/action-help', () => ({ confirmAction: vi.fn(async () => false) }));
vi.mock('@/components/ui/sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

beforeEach(() => {
  dashboards.mockReset();
});

describe('#684 DashboardsView: состояние ошибки загрузки', () => {
  it('при ошибке 500 от GET /api/dashboards показывает только баннер с «Повторить», без ложного «Дашбордов пока нет»', async () => {
    let resolveRetry!: (value: never[]) => void;
    const retryPromise = new Promise<never[]>((resolve) => { resolveRetry = resolve; });
    dashboards
      .mockRejectedValueOnce(new Error('Внутренняя ошибка сервера (500)'))
      .mockReturnValueOnce(retryPromise);

    const host = document.createElement('div');
    const app = createApp(DashboardsView);
    app.mount(host);
    try {
      await vi.waitFor(() => expect(host.querySelector('[role="alert"]')?.textContent).toContain('Внутренняя ошибка сервера (500)'));
      expect(host.textContent).not.toContain('Дашбордов пока нет');
      expect(host.textContent).not.toContain('Создать дашборд');

      const retryBtn = host.querySelector<HTMLButtonElement>('[role="alert"] button');
      expect(retryBtn?.textContent).toContain('Повторить');
      retryBtn!.click();
      await nextTick();

      expect(host.querySelector('[role="alert"]')).toBeNull();
      expect(host.textContent).not.toContain('Дашбордов пока нет');

      resolveRetry([]);
      await vi.waitFor(() => expect(host.textContent).toContain('Дашбордов пока нет'));
      expect(dashboards).toHaveBeenCalledTimes(2);
    } finally {
      app.unmount();
    }
  });
});
