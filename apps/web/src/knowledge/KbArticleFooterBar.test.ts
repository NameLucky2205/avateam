// @vitest-environment happy-dom
// Панель под статьёй БЗ: «Ознакомлен», наборы новичка (#438) и «Помогло» / «Устарело» (#439).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import KbArticleFooterBar from './KbArticleFooterBar.vue';

const mocks = vi.hoisted(() => ({
  getPageEngagement: vi.fn(),
  acknowledge: vi.fn(),
  requestAcknowledgements: vi.fn(),
  submitFeedback: vi.fn(),
  resolveFeedback: vi.fn(),
  listOnboardingPacks: vi.fn(),
  feedbackStats: vi.fn(),
}));

vi.mock('../api', () => ({
  api: {
    kbEngagement: mocks,
  },
}));
vi.mock('@/components/ui/sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

let app: App | undefined;
let host: HTMLDivElement;

const flush = async () => {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
    await nextTick();
  }
};

function baseEngagement(over: Record<string, unknown> = {}) {
  return {
    pageId: 33,
    acknowledgements: {
      pageId: 33,
      latestRequest: {
        id: 12,
        pageId: 33,
        revisionVersion: 2,
        requestedBy: 1,
        requestedByName: 'Админ',
        requestedAt: '2026-12-15T10:00:00.000Z',
        note: 'Обновили чек-лист деплоя',
        totalCount: 3,
        acknowledgedCount: 1,
        pendingCount: 2,
        receipts: [
          { userId: 5, userName: 'Анна', acknowledgedAt: null },
          { userId: 6, userName: 'Борис', acknowledgedAt: '2026-12-15T11:00:00.000Z' },
          { userId: 7, userName: 'Вера', acknowledgedAt: null },
        ],
      },
      history: [],
      myPending: true,
      myAcknowledgedAt: null,
      canRequest: true,
    },
    feedback: {
      pageId: 33,
      helpfulCount: 4,
      outdatedCount: 1,
      openOutdatedCount: 1,
      userMarkedHelpful: false,
      canResolve: true,
      openOutdated: [
        {
          id: 71,
          pageId: 33,
          userId: 6,
          userName: 'Борис',
          kind: 'outdated',
          comment: 'Порт БД изменился на 5544',
          status: 'open',
          resolvedBy: null,
          resolvedByName: null,
          resolvedAt: null,
          createdAt: '2026-12-15T11:30:00.000Z',
        },
      ],
      recentResolved: [],
    },
    ...over,
  };
}

const pageId = ref(33);
const openedPage = vi.fn();

async function mount() {
  pageId.value = 33;
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    render: () =>
      h(KbArticleFooterBar, {
        pageId: pageId.value,
        pageTitle: 'Регламент выкладки',
        space: 'wiki',
        users: [{ id: 5, name: 'Анна' }, { id: 6, name: 'Борис' }],
        pages: [],
        onOpenPage: openedPage,
      }),
  });
  app.mount(host);
  await flush();
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getPageEngagement.mockResolvedValue(baseEngagement());
  mocks.acknowledge.mockResolvedValue({
    ...baseEngagement().acknowledgements,
    myPending: false,
    myAcknowledgedAt: '2026-12-15T12:00:00.000Z',
  });
  mocks.submitFeedback.mockResolvedValue({ id: 72, kind: 'helpful' });
  mocks.resolveFeedback.mockResolvedValue({ id: 71, status: 'resolved' });
  mocks.listOnboardingPacks.mockResolvedValue({
    canManage: true,
    items: [
      {
        id: 4,
        roleKey: 'dev',
        title: 'Старт разработчика',
        pageIds: [33, 34],
        pages: [
          { id: 33, title: 'Регламент выкладки', space: 'wiki', acknowledgedByMe: true },
          { id: 34, title: 'Настройка локальной БД', space: 'wiki', acknowledgedByMe: false },
        ],
        completedCount: 1,
        totalCount: 2,
        percent: 50,
        createdBy: 1,
        createdByName: 'Админ',
        updatedAt: '2026-12-15T10:00:00.000Z',
      },
    ],
  });
  mocks.feedbackStats.mockResolvedValue({
    items: [],
    totals: { helpful: 4, outdated: 1, openOutdated: 1, pagesWithOpenOutdated: 1 },
  });
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  host?.remove();
  document.body.innerHTML = '';
});

describe('KbArticleFooterBar (#438 & #439)', () => {
  it('показывает баннер «Ознакомлен» для ожидающего пользователя и подтверждает по клику', async () => {
    await mount();

    const banner = host.querySelector('[data-test="kb-ack-banner"]');
    expect(banner).not.toBeNull();
    expect(banner!.textContent).toContain('ред. 2');
    expect(banner!.textContent).toContain('Обновили чек-лист деплоя');

    host.querySelector<HTMLButtonElement>('[data-test="kb-ack-confirm-btn"]')!.click();
    await flush();

    expect(mocks.acknowledge).toHaveBeenCalledWith(33, 12);
    expect(host.querySelector('[data-test="kb-ack-banner"]')).toBeNull();
  });

  it('отправляет отметку «Помогло» и отображает счётчик', async () => {
    await mount();

    const btn = host.querySelector<HTMLButtonElement>('[data-test="kb-helpful-btn"]')!;
    expect(btn.textContent).toContain('Помогло');
    expect(btn.textContent).toContain('(4)');

    btn.click();
    await flush();

    expect(mocks.submitFeedback).toHaveBeenCalledWith(33, { kind: 'helpful' });
  });

  it('показывает открытые замечания «Устарело» и позволяет редактору закрыть замечание', async () => {
    await mount();

    const panel = host.querySelector('[data-test="kb-outdated-panel"]');
    expect(panel).not.toBeNull();
    expect(panel!.textContent).toContain('Порт БД изменился на 5544');

    host.querySelector<HTMLButtonElement>('[data-test="kb-resolve-btn-71"]')!.click();
    await flush();

    expect(mocks.resolveFeedback).toHaveBeenCalledWith(71);
  });

  it('открывает диалог наборов новичка и переходит к выбранной статье', async () => {
    await mount();

    host.querySelector<HTMLButtonElement>('[data-test="kb-packs-btn"]')!.click();
    await flush();

    expect(mocks.listOnboardingPacks).toHaveBeenCalledTimes(1);
    const packEl = document.querySelector('[data-test="kb-pack-item-4"]');
    expect(packEl).not.toBeNull();
    expect(packEl!.textContent).toContain('Старт разработчика');
    expect(packEl!.textContent).toContain('1 из 2 (50%)');

    const linkBtn = [...packEl!.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Настройка локальной БД'),
    );
    expect(linkBtn).toBeDefined();
    linkBtn!.click();
    await flush();

    expect(openedPage).toHaveBeenCalledWith(34);
  });
});
