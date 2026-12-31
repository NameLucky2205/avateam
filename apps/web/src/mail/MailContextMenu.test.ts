// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import type { MailThread } from '../api';
import MailList from './MailList.vue';

// Данные из API не нужны; само меню Reka, портал и обработчики списка настоящие.
vi.mock('../api', () => ({ api: {} }));
vi.mock('./use-mail', () => ({ useMail: () => ({ createLabel: vi.fn() }) }));

let app: App | undefined;
let root: HTMLDivElement;
const selected = ref(new Set<string>());
const rule = vi.fn();
const open = vi.fn();
const threads: MailThread[] = Array.from({ length: 4 }, (_, i) => ({
  threadId: `mail-${i}`, subject: `Проверочное письмо ${i + 1}`,
  last: { name: `Отправитель ${i + 1}`, email: `sender${i}@example.test` },
  date: '2026-10-26T09:00:00Z', count: 1, unread: 1, starred: false,
  hasAttachments: false, isClient: false, preview: 'Текст письма', folder: 'inbox',
  contactId: null, contactName: null, labelIds: [], messageIds: [i + 1], mailboxEmail: null,
}));
// Сначала прокручиваем микрозадачи Vue (ContextMenuTrigger → Presence → DismissableLayer),
// чтобы reka-ui успел запланировать setTimeout(..., 0) для слушателя pointerdown до таймера
// теста — иначе под нагрузкой CI монтирование > 30 мс и таймер теста срабатывает раньше.
const flush = async () => {
  for (let i = 0; i < 4; i++) await nextTick();
  await new Promise(resolve => setTimeout(resolve, 20));
  for (let i = 0; i < 4; i++) await nextTick();
};

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  selected.value = new Set(threads.map(t => t.threadId));
  rule.mockClear(); open.mockClear();
  root = document.createElement('div'); document.body.append(root);
  app = createApp({ setup: () => () => h('main', [
    h('h1', 'Почта AVATEAM'), h('button', { id: 'outside-menu' }, 'Вне меню'),
    h(MailList, {
      threads, activeThreadId: null, loading: false, checking: false, sortBy: 'date_desc',
      filters: { unreadOnly: false, realOnly: false, withAttachments: false, starredOnly: false },
      activeFilterCount: 0, labels: [{ id: 11, name: 'Проверенная полка', color: '#3b82f6' }],
      activeLabelName: null, savedFilterName: null, searchQuery: '',
      isSelected: (id: string) => selected.value.has(id), selectionCount: selected.value.size,
      hasSelection: selected.value.size > 0, allSelected: selected.value.size === 4,
      bulkBusy: false, currentFolder: 'inbox', showMailbox: false, hiddenCount: 0,
      scopeLabel: 'Все ящики', onRowLabelRule: rule, onOpen: open,
      onToggleSelect: (id: string) => {
        const next = new Set(selected.value);
        if (!next.delete(id)) next.add(id);
        selected.value = next;
      },
    }),
  ]) });
  app.mount(root);
});
afterEach(async () => { app?.unmount(); root.remove(); await flush(); vi.unstubAllGlobals(); });

async function rightClick(): Promise<HTMLElement> {
  root.querySelector<HTMLElement>('[data-thread-id="mail-0"]')!.dispatchEvent(new MouseEvent('contextmenu', {
    bubbles: true, cancelable: true, button: 2, clientX: 150, clientY: 150,
  }));
  await flush();
  const menu = document.querySelector<HTMLElement>('[role="menu"]');
  expect(menu).not.toBeNull();
  return menu!;
}

it('правый клик по одному из четырёх выбранных писем сохраняет доступность всей почты', async () => {
  await rightClick();
  expect(root.getAttribute('aria-hidden')).not.toBe('true');
  expect(root.querySelector('main')!.closest('[aria-hidden="true"], [inert]')).toBeNull();
  expect(document.body.style.pointerEvents).not.toBe('none');
  expect(root.querySelectorAll('[data-thread-id] [role="checkbox"][aria-checked="true"]')).toHaveLength(4);
  expect(selected.value.size).toBe(4);
  expect(open).not.toHaveBeenCalled();
});

it('Escape закрывает меню без открытия письма и сброса выбора', async () => {
  const menu = await rightClick();
  menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await flush();
  expect(document.querySelector('[role="menu"]')).toBeNull();
  expect(selected.value.size).toBe(4);
  expect(open).not.toHaveBeenCalled();
});

it('щелчок вне меню закрывает его и сразу позволяет изменить выделение', async () => {
  await rightClick();
  const checkbox = root.querySelector<HTMLElement>('[data-thread-id="mail-3"] [role="checkbox"]')!;
  checkbox.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
  checkbox.click();
  await flush();
  expect(document.querySelector('[role="menu"]')).toBeNull();
  expect([...selected.value]).toEqual(['mail-0', 'mail-1', 'mail-2']);
  expect(open).not.toHaveBeenCalled();
});

it('подменю правила работает с клавиатуры и не скрывает выбранные письма', async () => {
  const menu = await rightClick();
  const trigger = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .find(el => el.textContent?.includes('Всегда класть в полку'))!;
  trigger.focus();
  trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  await flush();
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .find(el => el.textContent?.trim() === 'Проверенная полка')!;
  expect(item).toBeDefined();
  item.click();
  await flush();
  expect(rule).toHaveBeenCalledTimes(1);
  expect(rule).toHaveBeenCalledWith({ email: 'sender0@example.test', labelId: 11 });
  expect(selected.value.size).toBe(4);
  expect(root.closest('[aria-hidden="true"], [inert]')).toBeNull();
});
