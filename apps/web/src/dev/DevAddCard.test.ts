// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, ref, type App } from 'vue';
import DevAddCard from './DevAddCard.vue';
import type { BoardCandidate, BoardColumn } from '../api';

/**
 * «Добавить существующую задачу» не переоткрывает выполненную молча.
 *
 * Жучки №148 и №158 (QA, 17.10.2026): #60732 «Выполнена» после добавления в
 * Backlog стала «Новой». Теперь закрытая задача в колонку с другим статусом —
 * только с ответом человека: «Положить в «Готово»» или «Вернуть в работу».
 */
const { candidates, move, success, error, recordLinks, confirmAction } = vi.hoisted(() => ({
  recordLinks: vi.fn(), confirmAction: vi.fn(),
  candidates: vi.fn(), move: vi.fn(), success: vi.fn(), error: vi.fn(),
}));
vi.mock('../api', () => ({ api: { recordLinks, boards: { candidates, move } } }));
vi.mock('@/lib/action-help', () => ({ confirmAction }));
vi.mock('@/components/ui/sonner', () => ({ toast: { success, error } }));

const columns: BoardColumn[] = [
  { id: 1, name: 'Backlog', color: null, position: 0, statusKey: 'new', stage: 'backlog', wipLimit: null, wipMinutes: null },
  { id: 4, name: 'Готово', color: null, position: 3, statusKey: 'done', stage: 'done', wipLimit: null, wipMinutes: null },
];
const doneTask: BoardCandidate = {
  id: 60732, seq: 60732, title: 'QA-TEST', statusName: 'Выполнена', statusKey: 'done', statusActive: false, placed: false,
};
const openTask: BoardCandidate = { ...doneTask, id: 7, seq: 7, statusName: 'Новая', statusKey: 'new', statusActive: true };

const target = ref(1);
let app: App;
let host: HTMLDivElement;
let added: ReturnType<typeof vi.fn<(recordId: number) => void>>;
const flush = async () => { await new Promise((r) => setTimeout(r, 0)); await nextTick(); };
const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button')]
  .find((b) => b.textContent?.includes(text));

async function search(found: BoardCandidate[]): Promise<void> {
  candidates.mockResolvedValue(found);
  host.querySelector('button')!.click();
  await flush();
  const input = document.querySelector('input')!;
  expect(input.value).toBe('');
  input.value = 'QA'; input.dispatchEvent(new Event('input'));
  await new Promise((r) => setTimeout(r, 300)); await flush();
}

beforeEach(() => {
  vi.resetAllMocks();
  target.value = 1;
  recordLinks.mockResolvedValue([{ kind: 'blocks', dir: 'in', otherId: 8, otherTitle: 'Дождаться сборки', otherOpen: true }]);
  move.mockResolvedValue({ statusChanged: false });
  added = vi.fn<(recordId: number) => void>();
  host = document.createElement('div'); document.body.append(host);
  app = createApp(defineComponent({ setup: () => () => h(DevAddCard, {
    boardId: 5, columnId: target.value, columns, onAdded: added,
  }, () => h('button', 'Добавить')) }));
  app.mount(host);
});
afterEach(() => { app.unmount(); host.remove(); });

describe('размещение в «Готово»', () => {
  it('показывает оба номера и проверяет блокеры до первого перемещения, в том числе при повторе с подзадачами', async () => {
    target.value = 4;
    await search([{ ...openTask, seq: 42 }]);
    const pick = button('QA-TEST')!;
    expect(pick.textContent).toContain('AVA-7 · #42');
    for (const action of ['cancel', 'confirm']) {
      pick.focus();
      pick.click();
      await flush();
      expect(recordLinks).toHaveBeenCalledWith(7);
      expect(document.querySelector('[data-test="blocked-drop-dialog"]')?.textContent).toContain('Ждёт AVA-8');
      expect(move).not.toHaveBeenCalled();
      if (action === 'confirm') {
        move.mockRejectedValueOnce(Object.assign(new Error('Открыты подзадачи'), { code: 'open_children' }));
        confirmAction.mockResolvedValueOnce(true);
      }
      document.querySelector<HTMLButtonElement>(`[data-test="blocked-drop-${action}"]`)!.click();
      await flush();
      if (action === 'cancel') expect(document.activeElement).toBe(pick);
    }
    expect(recordLinks).toHaveBeenCalledTimes(2);
    expect(move).toHaveBeenCalledTimes(2);
    expect(move).toHaveBeenLastCalledWith(7, 4, undefined, undefined, { closeChildren: true });
    expect(added).toHaveBeenCalledOnce();
  });

  it('не применяет запоздалый ответ после смены колонки', async () => {
    let finish!: (links: unknown[]) => void;
    recordLinks.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    target.value = 4;
    await search([openTask]);
    button('QA-TEST')!.click();
    target.value = 1;
    await nextTick();
    finish([]);
    await flush();
    expect(move).not.toHaveBeenCalled();
  });

  it('при ошибке связей оставляет список открытым и позволяет повторить', async () => {
    target.value = 4;
    recordLinks.mockRejectedValueOnce(new Error('Связи недоступны')).mockResolvedValueOnce([]);
    await search([openTask]);
    const pick = button('QA-TEST')!;
    pick.click();
    await flush();
    expect(error).toHaveBeenCalledWith('Связи недоступны');
    expect(move).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(pick);
    pick.click();
    await flush();
    expect(move).toHaveBeenCalledOnce();
  });

  it.each([doneTask, { ...openTask, placed: true }])('без вопроса, если статус сохраняется ($id)', async (task) => {
    target.value = 4;
    await search([task]);
    button('QA-TEST')!.click();
    await flush();
    expect(recordLinks).not.toHaveBeenCalled();
    expect(move).toHaveBeenCalledWith(task.id, 4, undefined, undefined, undefined);
  });
});

describe('добавление закрытой задачи', () => {
  it('поиск существующей задачи не читает и не перезаписывает черновик новой', async () => {
    const key = 'avateam.dev.quick-card.v1.7.12.5.1';
    localStorage.setItem(key, 'Новая задача');
    try {
      const count = localStorage.length;
      await search([openTask]);
      expect(candidates).toHaveBeenCalledWith(5, 'QA');
      button('QA-TEST')!.click(); await flush();
      expect(localStorage.length).toBe(count);
      expect(localStorage.getItem(key)).toBe('Новая задача');
    } finally { localStorage.removeItem(key); }
  });
  it('выполненная в Backlog — сначала вопрос, сервер не трогаем', async () => {
    await search([doneTask]);
    button('QA-TEST')!.click(); await flush();

    expect(move).not.toHaveBeenCalled();
    expect(document.querySelector('[data-closed-choice]')!.textContent).toContain('В колонке «Backlog» она вернётся в работу');
  });

  it('«Положить в «Готово»» — встаёт в колонку её статуса, без согласия на возврат', async () => {
    await search([doneTask]);
    button('QA-TEST')!.click(); await flush();
    button('Положить в «Готово»')!.click(); await flush();

    expect(move).toHaveBeenCalledWith(60732, 4, undefined, undefined, undefined);
    expect(added).toHaveBeenCalledWith(60732);
  });

  it('«Вернуть в работу» — в Backlog с явным согласием', async () => {
    await search([doneTask]);
    button('QA-TEST')!.click(); await flush();
    button('Вернуть в работу')!.click(); await flush();

    expect(move).toHaveBeenCalledWith(60732, 1, undefined, undefined, { reopen: true });
  });

  it('«Отмена» — ничего не добавлено, снова список', async () => {
    await search([doneTask]);
    button('QA-TEST')!.click(); await flush();
    button('Отмена')!.click(); await flush();

    expect(move).not.toHaveBeenCalled();
    expect(document.querySelector('[data-closed-choice]')).toBeNull();
  });

  it.each([true, false])('смена поиска не скрывает результат уже отправленного переноса (успех %s)', async (ok) => {
    let finish!: () => void;
    move.mockReturnValueOnce(new Promise((resolve, reject) => {
      finish = () => ok ? resolve({ statusChanged: false }) : reject(new Error('Не сохранено'));
    }));
    await search([openTask]);
    button('QA-TEST')!.click();
    await flush();
    expect(move).toHaveBeenCalledOnce();
    const input = document.querySelector('input')!;
    input.value = 'Новая строка';
    input.dispatchEvent(new Event('input'));
    await nextTick();
    finish();
    await flush();
    if (ok) expect(added).toHaveBeenCalledWith(openTask.id);
    else {
      expect(added).not.toHaveBeenCalled();
      expect(error).toHaveBeenCalledWith('Не сохранено');
    }
    expect(document.querySelector('input')?.value).toBe('Новая строка');
  });

  it('рабочая задача добавляется сразу, как раньше', async () => {
    await search([openTask]);
    button('QA-TEST')!.click(); await flush();

    expect(move).toHaveBeenCalledWith(7, 1, undefined, undefined, undefined);
  });
});
