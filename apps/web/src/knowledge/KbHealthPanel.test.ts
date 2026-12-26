// @vitest-environment happy-dom
// Панель «Здоровье базы» (GitLab #309): KPI, 5 вкладок, быстрая проверка и массовое назначение владельца.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import type { KbHealthReport } from '../api';
import { chooseOption } from '../dev/dev-select.test-helper';
import KbHealthPanel from './KbHealthPanel.vue';

const mocks = vi.hoisted(() => ({
  health: vi.fn(),
  verifyPage: vi.fn(),
  bulkAssignOwner: vi.fn(),
  updateOwnership: vi.fn(),
}));

vi.mock('../api', () => ({
  api: {
    kbHealth: mocks,
  },
}));

vi.mock('@/components/ui/sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

function sampleReport(): KbHealthReport {
  return {
    totals: {
      totalPages: 4,
      verifiedPages: 1,
      overdueCount: 1,
      ownerlessCount: 2,
      zeroViewsCount: 1,
      orphansCount: 1,
      openOutdatedFeedbackCount: 1,
    },
    overdue: [
      {
        id: 10,
        title: 'Регламент релизов',
        space: 'wiki',
        projectId: 7,
        projectName: 'Платформа',
        ownerId: 5,
        ownerName: 'Анна Смирнова',
        freshnessStatus: 'stale',
        verifiedAt: '2025-01-01T00:00:00.000Z',
        reviewDueAt: '2025-04-01T00:00:00.000Z',
        reviewIntervalDays: 90,
        viewCount: 14,
        lastViewedAt: '2026-12-10T00:00:00.000Z',
        updatedAt: '2026-01-10T00:00:00.000Z',
        openOutdatedCount: 1,
        lastOutdatedComment: 'Обновите порт БД',
        canEdit: true,
      },
    ],
    ownerless: [
      {
        id: 21,
        title: 'Статья из Weeek 1',
        space: 'wiki',
        projectId: null,
        projectName: null,
        ownerId: null,
        ownerName: null,
        freshnessStatus: 'unverified',
        verifiedAt: null,
        reviewDueAt: null,
        reviewIntervalDays: null,
        viewCount: 0,
        lastViewedAt: null,
        updatedAt: '2026-09-01T00:00:00.000Z',
        openOutdatedCount: 0,
        lastOutdatedComment: null,
        canEdit: true,
      },
      {
        id: 22,
        title: 'Статья из Weeek 2',
        space: 'wiki',
        projectId: null,
        projectName: null,
        ownerId: null,
        ownerName: null,
        freshnessStatus: 'unverified',
        verifiedAt: null,
        reviewDueAt: null,
        reviewIntervalDays: null,
        viewCount: 3,
        lastViewedAt: '2026-11-01T00:00:00.000Z',
        updatedAt: '2026-09-02T00:00:00.000Z',
        openOutdatedCount: 0,
        lastOutdatedComment: null,
        canEdit: true,
      },
    ],
    zeroViews: [
      {
        id: 21,
        title: 'Статья из Weeek 1',
        space: 'wiki',
        projectId: null,
        projectName: null,
        ownerId: null,
        ownerName: null,
        freshnessStatus: 'unverified',
        verifiedAt: null,
        reviewDueAt: null,
        reviewIntervalDays: null,
        viewCount: 0,
        lastViewedAt: null,
        updatedAt: '2026-09-01T00:00:00.000Z',
        openOutdatedCount: 0,
        lastOutdatedComment: null,
        canEdit: true,
      },
    ],
    orphans: [
      {
        id: 21,
        title: 'Статья из Weeek 1',
        space: 'wiki',
        projectId: null,
        projectName: null,
        ownerId: null,
        ownerName: null,
        freshnessStatus: 'unverified',
        verifiedAt: null,
        reviewDueAt: null,
        reviewIntervalDays: null,
        viewCount: 0,
        lastViewedAt: null,
        updatedAt: '2026-09-01T00:00:00.000Z',
        openOutdatedCount: 0,
        lastOutdatedComment: null,
        canEdit: true,
      },
    ],
    openOutdatedFeedback: [
      {
        id: 10,
        title: 'Регламент релизов',
        space: 'wiki',
        projectId: 7,
        projectName: 'Платформа',
        ownerId: 5,
        ownerName: 'Анна Смирнова',
        freshnessStatus: 'stale',
        verifiedAt: '2025-01-01T00:00:00.000Z',
        reviewDueAt: '2025-04-01T00:00:00.000Z',
        reviewIntervalDays: 90,
        viewCount: 14,
        lastViewedAt: '2026-12-10T00:00:00.000Z',
        updatedAt: '2026-01-10T00:00:00.000Z',
        openOutdatedCount: 1,
        lastOutdatedComment: 'Обновите порт БД',
        canEdit: true,
      },
    ],
    canBulkAssign: true,
  };
}

let app: App | undefined;
let host: HTMLDivElement;
const onOpenPage = vi.fn();
const onClose = vi.fn();

async function flush(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
}

async function mountPanel(): Promise<void> {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    render: () => h(KbHealthPanel, {
      space: 'wiki',
      users: [
        { id: 5, name: 'Анна Смирнова' },
        { id: 6, name: 'Борис Иванов' },
      ],
      onOpenPage,
      onClose,
    }),
  });
  app.mount(host);
  await flush();
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.health.mockResolvedValue(sampleReport());
  mocks.verifyPage.mockResolvedValue({
    pageId: 10,
    ownerId: 5,
    ownerName: 'Анна Смирнова',
    freshnessStatus: 'verified',
    verifiedAt: '2026-12-16T05:00:00.000Z',
    reviewDueAt: '2027-03-16T05:00:00.000Z',
    reviewIntervalDays: 90,
    viewCount: 14,
    lastViewedAt: '2026-12-10T00:00:00.000Z',
  });
  mocks.bulkAssignOwner.mockResolvedValue({
    updatedCount: 2,
    pageIds: [21, 22],
    ownerId: 5,
    ownerName: 'Анна Смирнова',
  });
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
});

describe('KbHealthPanel (#309)', () => {
  it('показывает 5 вкладок здоровья, не использует нативный <select>, открывает статью и подтверждает актуальность', async () => {
    await mountPanel();

    expect(host.querySelectorAll('select')).toHaveLength(0);
    expect(host.querySelector('[data-test="kb-health-summary-pill"]')?.textContent).toContain('Проверено 1 из 4');
    expect(host.querySelector('[data-test="kb-health-row-10"]')?.textContent).toContain('Регламент релизов');

    // Открытие статьи из списка.
    host.querySelector<HTMLButtonElement>('[data-test="kb-health-open-10"]')!.click();
    expect(onOpenPage).toHaveBeenCalledWith(10);

    // Быстрое подтверждение актуальности.
    host.querySelector<HTMLButtonElement>('[data-test="kb-health-verify-10"]')!.click();
    await flush();
    expect(mocks.verifyPage).toHaveBeenCalledWith(10, { resolveOutdatedFeedback: false });

    // Вкладка замечаний «Устарело» показывает комментарий читателя.
    host.querySelector<HTMLButtonElement>('[data-test="kb-health-tab-openOutdatedFeedback"]')!.click();
    await nextTick();
    expect(host.textContent).toContain('Обновите порт БД');
  });

  it('массово назначает владельца на вкладке «Без владельца» без нативных <select>', async () => {
    await mountPanel();

    host.querySelector<HTMLButtonElement>('[data-test="kb-health-tab-ownerless"]')!.click();
    await nextTick();

    expect(host.querySelectorAll('select')).toHaveLength(0);
    expect(host.querySelector('[data-test="kb-health-bulk-bar"]')).not.toBeNull();

    // Выбираем все статьи без владельца.
    host.querySelector<HTMLElement>('[data-test="kb-health-select-all"]')!.click();
    await nextTick();

    // Выбираем владельца через UI Kit DevSelect.
    await chooseOption(host.querySelector<HTMLButtonElement>('[data-test="kb-health-bulk-owner-select"]')!, 'Анна Смирнова');
    await nextTick();

    const submitBtn = host.querySelector<HTMLButtonElement>('[data-test="kb-health-bulk-submit"]')!;
    expect(submitBtn.disabled).toBe(false);
    submitBtn.click();
    await flush();

    expect(mocks.bulkAssignOwner).toHaveBeenCalledWith({
      pageIds: [21, 22],
      ownerId: 5,
      reviewIntervalDays: 90,
    });
  });
});
