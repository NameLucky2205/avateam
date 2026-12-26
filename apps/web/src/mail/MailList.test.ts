// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, reactive } from 'vue';
import type { MailThread } from '../api';
import MailList from './MailList.vue';

vi.mock('../api', () => ({ api: {} }));

// Context-menu actions use the singleton store; this suite covers the list's props and events.
vi.mock('./MailContextMenu.vue', async () => {
  const { defineComponent } = await import('vue');
  return {
    default: defineComponent({
      inheritAttrs: false,
      setup: (_, { slots }) => () => slots.default?.(),
    }),
  };
});

const existing: MailThread = {
  threadId: 'existing', subject: 'Письмо остаётся на месте',
  last: { name: 'Отправитель', email: 'sender@example.test' },
  date: '2026-10-01T01:00:00Z', count: 1, unread: 1, starred: false,
  hasAttachments: false, isClient: false, preview: 'Текст письма', folder: 'inbox',
  contactId: null, contactName: null, labelIds: [], messageIds: [1], mailboxEmail: null,
};

type ListProps = InstanceType<typeof MailList>['$props'];
let cleanup: (() => void) | undefined;

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  vi.useRealTimers();
});

function mount(overrides: Partial<ListProps> = {}) {
  const onRefresh = vi.fn();
  const onSearch = vi.fn();
  const onToggleFilter = vi.fn();
  const onOpen = vi.fn();
  const props = reactive({
    threads: [existing], activeThreadId: 'existing', loading: false, checking: false,
    sortBy: 'date_desc' as const,
    filters: { unreadOnly: false, realOnly: false, withAttachments: false, starredOnly: false },
    activeFilterCount: 0, labels: [], activeLabelName: null, savedFilterName: null,
    searchQuery: '', isSelected: () => false, selectionCount: 0, hasSelection: false,
    allSelected: false, bulkBusy: false, currentFolder: 'inbox' as const,
    showMailbox: false, hiddenCount: 0, scopeLabel: 'Все ящики',
    ...overrides,
  });
  const root = document.createElement('div');
  document.body.append(root);
  const app = createApp({
    setup: () => () => h(MailList, { ...props, onRefresh, onSearch, onToggleFilter, onOpen }),
  });
  app.mount(root);
  cleanup = () => { app.unmount(); root.remove(); };
  return { root, props, onRefresh, onSearch, onToggleFilter, onOpen };
}

function refreshButton(root: HTMLElement): HTMLButtonElement {
  return root.querySelector<HTMLButtonElement>('button[aria-label^="Провер"]')!;
}

describe('mail list during a check', () => {
  it('keeps rows openable and search and filters usable while only refresh is busy', async () => {
    const { root, props, onRefresh, onSearch, onToggleFilter, onOpen } = mount({ checking: true });
    await nextTick();
    const refresh = refreshButton(root);
    expect(root.textContent).toContain(existing.subject);
    expect(root.querySelectorAll('[data-thread-id]')).toHaveLength(1);
    expect(root.querySelector('.animate-pulse')).toBeNull();
    expect(refresh.disabled).toBe(true);
    expect(refresh.getAttribute('aria-label')).toBe('Проверяем почту…');
    expect(refresh.querySelector('.animate-spin')).not.toBeNull();
    refresh.click();
    expect(onRefresh).not.toHaveBeenCalled();

    root.querySelector<HTMLElement>('[data-thread-id="existing"]')!.click();
    expect(onOpen).toHaveBeenCalledWith('existing');
    const filter = [...root.querySelectorAll('button')]
      .find((button) => button.textContent?.includes('Непрочитанные'))!;
    expect(filter.disabled).toBe(false);
    filter.click();
    expect(onToggleFilter).toHaveBeenCalledWith('unreadOnly');

    const input = root.querySelector<HTMLInputElement>('input[placeholder="Поиск в письмах…"]')!;
    expect(input.disabled).toBe(false);
    input.value = 'договор';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    await vi.advanceTimersByTimeAsync(300);
    expect(onSearch).toHaveBeenCalledWith('договор');

    props.checking = false;
    await nextTick();
    expect(refresh.disabled).toBe(false);
    expect(refresh.getAttribute('aria-label')).toBe('Проверить почту');
    expect(refresh.querySelector('.animate-spin')).toBeNull();
    refresh.click();
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(root.querySelectorAll('[data-thread-id]')).toHaveLength(1);
  });

  it('shows the initial skeleton while an empty list is loading', async () => {
    const { root } = mount({ threads: [], loading: true });
    await nextTick();
    expect(root.querySelector('.animate-pulse')).not.toBeNull();
    expect(root.querySelector('[data-thread-id]')).toBeNull();
    expect(root.textContent).not.toContain('Писем нет');
    // Загрузка не запирает кнопку: ею запрашивают почту заново (жучок №111).
    expect(refreshButton(root).disabled).toBe(false);
  });

  it('keeps existing rows during a foreground list reload', async () => {
    const { root } = mount({ loading: true });
    await nextTick();
    expect(root.querySelector('[data-thread-id="existing"]')).not.toBeNull();
    expect(root.querySelector('.animate-pulse')).toBeNull();
    expect(refreshButton(root).disabled).toBe(false);
    expect(refreshButton(root).querySelector('.animate-spin')).not.toBeNull();
  });

  it('shows a loading failure rather than claiming the mailbox is empty', async () => {
    const { root } = mount({ threads: [], error: 'Почта долго не отвечает' });
    await nextTick();
    expect(root.querySelector('.animate-pulse')).toBeNull();
    expect(root.textContent).toContain('Не удалось загрузить письма');
    expect(root.textContent).toContain('Повторить загрузку');
    expect(root.textContent).not.toContain('Писем нет');
    expect(refreshButton(root).disabled).toBe(false);
  });

  it('форматирует инициалы без «, склонение переписки, превью без replmarker и цель звезды >= 24px', async () => {
    const rich: MailThread = {
      ...existing,
      threadId: 'rich',
      last: { name: 'ИП «СтройМонтаж»', email: 'stroy@example.test' },
      count: 2,
      preview: 'replmarker Счёт готов [cid:image001.png@01DB]',
    };
    const { root } = mount({ threads: [rich] });
    await nextTick();
    expect(root.textContent).toContain('ИС');
    expect(root.textContent).not.toContain('И«');
    expect(root.textContent).toContain('Счёт готов');
    expect(root.textContent).not.toContain('replmarker');
    expect(root.textContent).not.toContain('[cid:');
    const countBadge = root.querySelector('[title="2 письма в переписке"]');
    expect(countBadge).not.toBeNull();
    const starBtn = root.querySelector<HTMLButtonElement>('button[aria-label="Закрепить сверху"]')!;
    expect(starBtn.className).toContain('min-h-6');
    expect(starBtn.className).toContain('min-w-6');
  });
});
