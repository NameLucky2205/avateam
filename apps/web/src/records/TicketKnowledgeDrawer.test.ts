// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';

const mocks = vi.hoisted(() => ({
  wikiPages: vi.fn(),
  wikiPage: vi.fn(),
  search: vi.fn(),
  ticketSuggestions: vi.fn(),
  logTicketEvent: vi.fn(),
  createArticleRequest: vi.fn(),
}));
vi.mock('../api', () => ({
  api: {
    boards: {
      wikiPages: mocks.wikiPages,
      wikiPage: mocks.wikiPage,
    },
    helpdeskKnowledge: {
      search: mocks.search,
    },
  },
}));
vi.mock('../api/kb', () => ({
  kbApi: {
    ticketSuggestions: mocks.ticketSuggestions,
    logTicketEvent: mocks.logTicketEvent,
    createArticleRequest: mocks.createArticleRequest,
  },
}));
vi.mock('@/components/ui/sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import TicketKnowledgeDrawer from './TicketKnowledgeDrawer.vue';

let app: App | undefined;
let host: HTMLDivElement;
const inserted: Array<{ id: number; title: string; text: string; mode?: 'link' | 'quote' }> = [];
const closed = vi.fn();

const flush = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) {
    await Promise.resolve();
    await nextTick();
  }
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  inserted.length = 0;
  mocks.wikiPages.mockResolvedValue([
    { id: 10, title: 'Сброс пароля ЛК', kind: 'page', archivedAt: null, parentId: null, position: 0, updatedAt: '2026-10-01', icon: null },
    { id: 11, title: 'Папка инструкций', kind: 'folder', archivedAt: null, parentId: null, position: 1, updatedAt: '2026-10-01', icon: null },
  ]);
  mocks.search.mockResolvedValue([
    { id: 25, title: 'Настройка ЭЦП', kind: 'page', matchedIn: 'Установите КриптоПро CSP…' },
  ]);
  mocks.wikiPage.mockResolvedValue({
    id: 25,
    title: 'Настройка ЭЦП',
    kind: 'page',
    blocks: [{ type: 'text', html: '<p>Шаг 1. Установите КриптоПро CSP.</p><p>Шаг 2. Перезапустите браузер.</p>' }],
  });
  mocks.ticketSuggestions.mockResolvedValue({
    ticketId: 500,
    query: 'эцп криптопро',
    items: [
      { id: 25, title: 'Настройка ЭЦП', space: 'helpdesk', matchedIn: 'title', snippet: 'Установите КриптоПро CSP', rank: 0.9 },
    ],
  });
  mocks.logTicketEvent.mockResolvedValue({ id: 1, ticketId: 500, pageId: 25, action: 'open', createdAt: '2026-12-16' });
  mocks.createArticleRequest.mockResolvedValue({
    id: 7, ticketId: 500, userId: 2, userName: 'Оператор', space: 'helpdesk',
    topic: 'Настройка токена Рутокен', details: 'Клиент просит инструкцию', status: 'open',
    resolvedPageId: null, createdAt: '2026-12-16', updatedAt: '2026-12-16',
  });
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  vi.useRealTimers();
});

async function mount(props: { ticketId?: number | null; ticketTitle?: string | null; lastClientMessage?: string | null } = {}): Promise<void> {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    render: () => h(TicketKnowledgeDrawer, {
      ...props,
      onInsert: (payload: { id: number; title: string; text: string; mode?: 'link' | 'quote' }) => inserted.push(payload),
      onClose: closed,
    }),
  });
  app.mount(host);
  await flush();
}

describe('TicketKnowledgeDrawer (TEAM-005 & #308)', () => {
  it('ищет статьи через helpdeskKnowledge.search и раздельно вставляет ссылку и цитату без автоотправки', async () => {
    await mount();
    expect(mocks.wikiPages).toHaveBeenCalledWith('helpdesk');
    expect(host.textContent).toContain('Сброс пароля ЛК');
    expect(host.textContent).not.toContain('Папка инструкций');
    const titleBtn = host.querySelector<HTMLButtonElement>('[data-test="ticket-kb-list"] li > button')!;
    expect(titleBtn.className).toContain('min-h-6');

    const input = host.querySelector<HTMLInputElement>('[data-test="ticket-kb-search"]')!;
    input.value = 'ЭЦП';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(220);
    await flush();

    expect(mocks.search).toHaveBeenCalledWith('ЭЦП');
    expect(host.textContent).toContain('Настройка ЭЦП');

    // Вставить ссылку.
    host.querySelector<HTMLButtonElement>('[data-test="ticket-kb-insert-link-25"]')!.click();
    await flush();
    expect(inserted[0]).toMatchObject({
      id: 25,
      title: 'Настройка ЭЦП',
      mode: 'link',
    });
    expect(inserted[0]?.text).toContain('#view=knowledge&space=helpdesk&article=25');

    // Вставить цитату.
    host.querySelector<HTMLButtonElement>('[data-test="ticket-kb-insert-quote-25"]')!.click();
    await flush();
    expect(mocks.wikiPage).toHaveBeenCalledWith(25, 'helpdesk');
    expect(inserted[1]).toEqual({
      id: 25,
      title: 'Настройка ЭЦП',
      text: 'Шаг 1. Установите КриптоПро CSP.\nШаг 2. Перезапустите браузер.',
      mode: 'quote',
    });
  });

  it('автоматически подсказывает статьи при открытии тикета, логирует события и отправляет «Статьи нет — запросить»', async () => {
    await mount({
      ticketId: 500,
      ticketTitle: 'Ошибка ЭЦП в браузере',
      lastClientMessage: 'Не работает КриптоПро при подписании',
    });

    expect(mocks.ticketSuggestions).toHaveBeenCalledWith(500, 5);
    const sugBox = host.querySelector('[data-test="ticket-kb-suggestions"]')!;
    expect(sugBox).not.toBeNull();
    expect(sugBox.textContent).toContain('Настройка ЭЦП');
    expect(sugBox.textContent).toContain('Установите КриптоПро CSP');

    // Вставка ссылки логирует insert_link.
    host.querySelector<HTMLButtonElement>('[data-test="ticket-kb-insert-link-25"]')!.click();
    await flush();
    expect(mocks.logTicketEvent).toHaveBeenCalledWith({ ticketId: 500, pageId: 25, action: 'insert_link' });

    // Открытие предпросмотра логирует open.
    sugBox.querySelector<HTMLButtonElement>('li > button')!.click();
    await flush();
    expect(mocks.logTicketEvent).toHaveBeenCalledWith({ ticketId: 500, pageId: 25, action: 'open' });

    // «Статьи нет — запросить».
    host.querySelector<HTMLButtonElement>('[data-test="ticket-kb-request-toggle"]')!.click();
    await flush();
    const topicInput = host.querySelector<HTMLInputElement>('[data-test="ticket-kb-request-topic"]')!;
    expect(topicInput.value).toBe('Ошибка ЭЦП в браузере');
    topicInput.value = 'Настройка токена Рутокен';
    topicInput.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();

    host.querySelector<HTMLFormElement>('[data-test="ticket-kb-request-form"]')!.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    );
    await flush();

    expect(mocks.createArticleRequest).toHaveBeenCalledWith({
      topic: 'Настройка токена Рутокен',
      details: 'Не работает КриптоПро при подписании',
      ticketId: 500,
      space: 'helpdesk',
    });
  });

  it('локализует служебные значения matchedIn (title/text/body/tags) на русский без сырого английского (W3-P2-06)', async () => {
    mocks.search.mockResolvedValue([
      { id: 31, title: 'Статья 1', kind: 'page', matchedIn: 'title' },
      { id: 32, title: 'Статья 2', kind: 'page', matchedIn: 'text' },
      { id: 33, title: 'Статья 3', kind: 'page', matchedIn: 'tags' },
    ]);
    await mount();
    const input = host.querySelector<HTMLInputElement>('[data-test="ticket-kb-search"]')!;
    input.value = 'тест';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(220);
    await flush();

    expect(host.textContent).toContain('Совпадение в заголовке');
    expect(host.textContent).toContain('Совпадение в тексте');
    expect(host.textContent).toContain('Совпадение в тегах');
    expect(host.textContent).not.toMatch(/\b(title|text|tags)\b/);
  });
});
