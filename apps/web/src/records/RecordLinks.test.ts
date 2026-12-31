// @vitest-environment happy-dom
// Форма связей записи: вид «дубль», подпись по направлению, сообщение наверх.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';

const mocks = vi.hoisted(() => ({ recordLinks: vi.fn(), addLink: vi.fn(), deleteLink: vi.fn(), search: vi.fn(), confirmAction: vi.fn() }));
vi.mock('../api', () => ({ api: mocks }));
vi.mock('@/components/ui/sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/lib/action-help', () => ({ confirmAction: mocks.confirmAction }));

import RecordLinks from './RecordLinks.vue';
import { toast } from '@/components/ui/sonner';

const link = (over: Record<string, unknown>) => ({
  id: 1, fromId: 10, toId: 20, kind: 'rel', otherId: 20, dir: 'out', otherTitle: 'Другая',
  otherTypeKey: 'task', otherStatusKey: 'new', otherStatusName: 'Новая', ...over,
});

let host: HTMLDivElement;
let app: App | null = null;
const onChanged = vi.fn();
const onOpenRecord = vi.fn();
const flush = async () => { await new Promise((r) => setTimeout(r, 0)); await nextTick(); };
const kinds = () => [...host.querySelectorAll('[data-test="link-kind"]')].map((e) => e.textContent?.trim());

async function mount(): Promise<void> {
  app = createApp({ render: () => h(RecordLinks, { recordId: 10, onChanged, onOpenRecord }) });
  app.mount(host);
  await flush();
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.confirmAction.mockResolvedValue(true);
  host = document.createElement('div');
  document.body.appendChild(host);
});
afterEach(() => { app?.unmount(); app = null; host.remove(); });

describe('форма связей записи', () => {
  it('задача со связью «дубль» открывается, а не падает', async () => {
    mocks.recordLinks.mockResolvedValue([
      link({ id: 1, kind: 'duplicate', dir: 'out' }),
      link({ id: 2, kind: 'duplicate', dir: 'in', otherId: 21 }),
    ]);
    await mount();
    expect(kinds()).toEqual(['Дубль', 'Есть дубль']);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('неизвестный вид связи показывается как «Связана»', async () => {
    mocks.recordLinks.mockResolvedValue([link({ kind: 'будущий' })]);
    await mount();
    expect(kinds()).toEqual(['Связана']);
  });

  it('входящая связь подписана со стороны этой записи', async () => {
    mocks.recordLinks.mockResolvedValue([
      link({ id: 1, kind: 'blocks', dir: 'out' }),
      link({ id: 2, kind: 'blocks', dir: 'in', otherId: 21 }),
      link({ id: 3, kind: 'depends', dir: 'out', otherId: 22 }),
      link({ id: 4, kind: 'depends', dir: 'in', otherId: 23 }),
      link({ id: 5, kind: 'rel', dir: 'in', otherId: 24 }),
      link({ id: 6, kind: 'rel', dir: 'in', otherId: 25, derivedAs: 'проект' }),
    ]);
    await mount();
    expect(kinds()).toEqual(['Блокирует', 'Заблокирована', 'Зависит от', 'Блокирует', 'Связана', 'проект']);
  });

  it('удаление связи сообщает карточке новый список', async () => {
    mocks.recordLinks.mockResolvedValue([link({ id: 7 }), link({ id: 8, otherId: 21 })]);
    const rest = [link({ id: 8, otherId: 21 })];
    mocks.deleteLink.mockResolvedValue(rest);
    await mount();
    host.querySelector<HTMLButtonElement>('[data-test="link-remove"]')!.click();
    await flush();
    expect(mocks.deleteLink).toHaveBeenCalledWith(7);
    expect(onChanged).toHaveBeenCalledWith(rest);
    expect(kinds()).toHaveLength(1);
  });

  it('ошибка удаления ничего не сообщает наверх', async () => {
    mocks.recordLinks.mockResolvedValue([link({ id: 7 })]);
    mocks.deleteLink.mockRejectedValue(new Error('нет прав'));
    await mount();
    host.querySelector<HTMLButtonElement>('[data-test="link-remove"]')!.click();
    await flush();
    expect(onChanged).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith('нет прав');
  });

  it('отмена подтверждения не удаляет связь, а клик по названию открывает связанную запись', async () => {
    mocks.recordLinks.mockResolvedValue([link({ id: 7, otherId: 99, otherTitle: 'Договор №99' })]);
    mocks.confirmAction.mockResolvedValue(false);
    await mount();
    host.querySelector<HTMLButtonElement>('[data-test="link-remove"]')!.click();
    await flush();
    expect(mocks.confirmAction).toHaveBeenCalledOnce();
    expect(mocks.deleteLink).not.toHaveBeenCalled();

    host.querySelector<HTMLButtonElement>('[data-test="link-open"]')!.click();
    await flush();
    expect(onOpenRecord).toHaveBeenCalledWith(99);
  });

  it('удаление входящей связи (dir="in") перечитывает связи текущей записи, а не подменяет их связями источника (#749)', async () => {
    const incomingAB = link({ id: 7, fromId: 100, toId: 10, dir: 'in', otherId: 100, otherTitle: 'Задача A' });
    const outgoingBD = link({ id: 8, fromId: 10, toId: 40, dir: 'out', otherId: 40, otherTitle: 'Задача D' });
    const foreignAC = link({ id: 9, fromId: 100, toId: 30, dir: 'out', otherId: 30, otherTitle: 'Чужая C' });

    mocks.recordLinks
      .mockResolvedValueOnce([incomingAB, outgoingBD])
      .mockResolvedValueOnce([outgoingBD]);
    // Имитируем ответ DELETE /api/links/:id, возвращающий связи записи-источника A
    mocks.deleteLink.mockResolvedValueOnce([foreignAC]);

    await mount();
    host.querySelector<HTMLButtonElement>('[data-test="link-remove"]')!.click();
    await flush();

    expect(mocks.deleteLink).toHaveBeenCalledWith(7);
    expect(mocks.recordLinks).toHaveBeenCalledTimes(2);
    expect(mocks.recordLinks).toHaveBeenLastCalledWith(10);
    expect(onChanged).toHaveBeenCalledWith([outgoingBD]);
    expect(host.textContent).toContain('Задача D');
    expect(host.textContent).not.toContain('Чужая C');
  });

  it('при сбое перечитывания после удаления входящей связи убирает её локально и не подставляет чужие связи (#749)', async () => {
    const incomingAB = link({ id: 7, fromId: 100, toId: 10, dir: 'in', otherId: 100, otherTitle: 'Задача A' });
    const outgoingBD = link({ id: 8, fromId: 10, toId: 40, dir: 'out', otherId: 40, otherTitle: 'Задача D' });
    const foreignAC = link({ id: 9, fromId: 100, toId: 30, dir: 'out', otherId: 30, otherTitle: 'Чужая C' });

    mocks.recordLinks
      .mockResolvedValueOnce([incomingAB, outgoingBD])
      .mockRejectedValueOnce(new Error('network'));
    mocks.deleteLink.mockResolvedValueOnce([foreignAC]);

    await mount();
    host.querySelector<HTMLButtonElement>('[data-test="link-remove"]')!.click();
    await flush();

    expect(onChanged).toHaveBeenCalledWith([outgoingBD]);
    expect(host.textContent).toContain('Задача D');
    expect(host.textContent).not.toContain('Чужая C');
  });
});
