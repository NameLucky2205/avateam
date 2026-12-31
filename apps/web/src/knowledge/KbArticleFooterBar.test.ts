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
  updateOnboardingPack: vi.fn(),
  createOnboardingPack: vi.fn(),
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
  mocks.requestAcknowledgements.mockResolvedValue({
    id: 12,
    pageId: 33,
    revisionVersion: 2,
    requestedBy: 1,
    requestedByName: 'Админ',
    requestedAt: '2026-12-15T10:00:00.000Z',
    note: '',
    totalCount: 3,
    acknowledgedCount: 1,
    pendingCount: 2,
    receipts: [],
  });
  mocks.updateOnboardingPack.mockResolvedValue({ id: 4 });
  mocks.createOnboardingPack.mockResolvedValue({ id: 5 });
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

    expect(openedPage).toHaveBeenCalledWith(34, 'wiki');
  });

  it('#590: показывает ожидание и всех получателей при наличии новой редакции другим сотрудникам, а новый запрос по умолчанию добавляет в текущую редакцию', async () => {
    mocks.getPageEngagement.mockResolvedValueOnce(
      baseEngagement({
        acknowledgements: {
          pageId: 33,
          latestRequest: {
            id: 12,
            pageId: 33,
            revisionVersion: 2,
            requestedBy: 1,
            requestedByName: 'Админ',
            requestedAt: '2026-12-16T10:00:00.000Z',
            note: 'Для новичка Веры',
            totalCount: 1,
            acknowledgedCount: 0,
            pendingCount: 1,
            receipts: [{ userId: 7, userName: 'Вера', acknowledgedAt: null }],
          },
          history: [
            {
              id: 10,
              pageId: 33,
              revisionVersion: 1,
              requestedBy: 1,
              requestedByName: 'Админ',
              requestedAt: '2026-12-14T10:00:00.000Z',
              note: 'Первая рассылка команде',
              totalCount: 2,
              acknowledgedCount: 1,
              pendingCount: 1,
              receipts: [
                { userId: 5, userName: 'Анна', acknowledgedAt: null },
                { userId: 6, userName: 'Борис', acknowledgedAt: '2026-12-14T11:00:00.000Z' },
              ],
            },
          ],
          myPending: true,
          myAcknowledgedAt: null,
          myPendingRequestId: 10,
          myPendingRevision: 1,
          myPendingNote: 'Первая рассылка команде',
          activeReceipts: [
            { userId: 5, userName: 'Анна', acknowledgedAt: null, revisionVersion: 1 },
            { userId: 7, userName: 'Вера', acknowledgedAt: null, revisionVersion: 2 },
            { userId: 6, userName: 'Борис', acknowledgedAt: '2026-12-14T11:00:00.000Z', revisionVersion: 1 },
          ],
          totalCount: 3,
          acknowledgedCount: 1,
          pendingCount: 2,
          canRequest: true,
        },
      }),
    );

    await mount();

    // Баннер показывает именно ред. 1 (ожидающую квитанцию Анны), и подтверждает requestId=10.
    const banner = host.querySelector('[data-test="kb-ack-banner"]')!;
    expect(banner.textContent).toContain('ред. 1');
    expect(banner.textContent).toContain('Первая рассылка команде');
    expect(host.querySelector('[data-test="kb-ack-manage-btn"]')?.textContent).toContain('1 из 3');

    // Открываем диалог: видны все 3 получателя, история запросов и переключатель режима.
    host.querySelector<HTMLButtonElement>('[data-test="kb-ack-manage-btn"]')!.click();
    await flush();

    const receiptsList = document.querySelector('[data-test="kb-ack-receipts-list"]')!;
    expect(receiptsList.textContent).toContain('Анна');
    expect(receiptsList.textContent).toContain('Борис');
    expect(receiptsList.textContent).toContain('Вера');
    expect(document.querySelector('[data-test="kb-ack-history"]')?.textContent).toContain('История запросов (1)');

    // Подтверждение из баннера передаёт requestId=10.
    host.querySelector<HTMLButtonElement>('[data-test="kb-ack-confirm-btn"]')!.click();
    await flush();
    expect(mocks.acknowledge).toHaveBeenCalledWith(33, 10);

    // По умолчанию форма отправляет запрос с mode='add' (в текущую редакцию), а при переключении — 'new_revision'.
    const form = document.querySelector<HTMLFormElement>('[data-test="kb-ack-request-form"]')!;
    const checkboxes = [...form.querySelectorAll<HTMLButtonElement>('button[role="checkbox"]')];
    checkboxes[0]!.click();
    await nextTick();
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();
    expect(mocks.requestAcknowledgements).toHaveBeenLastCalledWith(33, {
      userIds: [5],
      note: '',
      mode: 'add',
    });

    const newRevBtn = document.querySelector<HTMLButtonElement>('[data-test="kb-ack-mode-new-rev"]')!;
    newRevBtn.click();
    await nextTick();
    checkboxes[1]!.click();
    await nextTick();
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();
    expect(mocks.requestAcknowledgements).toHaveBeenLastCalledWith(33, {
      userIds: [6],
      note: '',
      mode: 'new_revision',
    });
  });

  it('#591: переименование набора новичка не отправляет pageIds в PATCH', async () => {
    await mount();

    host.querySelector<HTMLButtonElement>('[data-test="kb-packs-btn"]')!.click();
    await flush();

    const packEl = document.querySelector('[data-test="kb-pack-item-4"]')!;
    const editBtn = [...packEl.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.trim() === 'Изменить',
    )!;
    editBtn.click();
    await flush();

    const form = document.querySelector<HTMLFormElement>('[data-test="kb-pack-form"]')!;
    const titleInput = form.querySelector<HTMLInputElement>('input[placeholder="Название набора"]')!;
    titleInput.value = 'Старт разработчика (обновлённый)';
    titleInput.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();

    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();

    expect(mocks.updateOnboardingPack).toHaveBeenCalledWith(4, {
      roleKey: 'dev',
      title: 'Старт разработчика (обновлённый)',
    });
  });

  it('#593: окно «Качество» показывает полные итоги и предупреждает о срезе списка при totalPages > items.length', async () => {
    mocks.feedbackStats.mockResolvedValueOnce({
      items: [
        {
          pageId: 33, title: 'Статья 1', space: 'wiki',
          helpfulCount: 1, outdatedCount: 2, openOutdatedCount: 1,
          totalVotes: 3, helpfulRatio: 33, lastOutdatedAt: null, lastOutdatedComment: 'Устарело',
        },
      ],
      totalPages: 55,
      totals: { helpful: 120, outdated: 30, openOutdated: 11, pagesWithOpenOutdated: 8 },
    });

    await mount();

    host.querySelector<HTMLButtonElement>('[data-test="kb-stats-btn"]')!.click();
    await flush();

    const dialog = document.querySelector('[data-test="kb-stats-dialog"]')!;
    expect(dialog.textContent).toContain('120');
    expect(dialog.textContent).toContain('30');
    expect(dialog.textContent).toContain('11');
    const note = document.querySelector('[data-test="kb-stats-truncated-note"]');
    expect(note).not.toBeNull();
    expect(note!.textContent).toContain('1 из 55');
  });
});
