// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';
import type { Board, BoardCard, BoardSummary } from '../api';

const mocks = vi.hoisted(() => ({ close: vi.fn(), cards: vi.fn(), facts: vi.fn(), success: vi.fn(), error: vi.fn() }));
vi.mock('../api', () => ({ api: { devSprints: { facts: mocks.facts }, boards: { cards: mocks.cards, close: mocks.close } } }));
vi.mock('@/components/ui/sonner', () => ({ toast: { success: mocks.success, error: mocks.error } }));
vi.mock('@/components/ui/dialog', () => {
  const Pass = defineComponent({ setup(_, { slots }) { return () => h('div', slots.default?.()); } });
  const Dialog = defineComponent({ props: { open: Boolean }, setup(p, { slots }) { return () => (p.open ? h('div', slots.default?.()) : null); } });
  return { Dialog, DialogContent: Pass, DialogHeader: Pass, DialogTitle: Pass, DialogFooter: Pass };
});

import DevSprintClose from './DevSprintClose.vue';
import { boardCloseTargets, nextSprintBoard } from './sprint-board-close';

const board = (id: number, over: Partial<Board> = {}): Board => ({
  id, projectId: 7, name: `Доска ${id}`, kind: 'standard', startsOn: null, endsOn: null, goal: null, position: id, closedAt: null,
  estimateScale: 'number',
  columns: [{ id: 1, name: 'В работе', stage: 'active' }, { id: 2, name: 'Готово', stage: 'done' }],
  ...over,
} as unknown as Board);
const card = (id: number, over: Partial<BoardCard> = {}): BoardCard => ({
  id, columnId: 1, title: `Задача ${id}`, seq: id, statusActive: true, estimate: null, assignees: [], subtasks: 0, subtasksDone: 0,
  canChange: true, blockedByCount: 0, ...over,
} as unknown as BoardCard);

const current = board(10, { kind: 'sprint', name: 'Релиз 3.6.0', startsOn: '2026-11-21', endsOn: '2026-12-31', goal: 'Выпустить' });
const next = board(11, { kind: 'sprint', name: 'Релиз 3.7.0', startsOn: '2027-01-11', endsOn: '2027-01-31' });
const old = board(9, { kind: 'sprint', name: 'Релиз 3.2.0', startsOn: '2026-06-01', position: 0 });
const foreign = board(12, { projectId: 8 });
const summary = { totalPoints: 0, donePoints: 0, totalCards: 4, doneCards: 1 } as BoardSummary;

let app: App | null = null;
let host: HTMLElement;
const closed = vi.fn();
const flush = async (): Promise<void> => { for (let i = 0; i < 8; i += 1) { await Promise.resolve(); await nextTick(); } };
const at = <T extends HTMLElement>(id: string): T | null => host.querySelector<T>(`[data-test="${id}"]`);
const click = async (id: string): Promise<void> => { at(id)!.click(); await flush(); };
async function mount(boards: Board[]): Promise<void> {
  host = document.createElement('div');
  document.body.appendChild(host);
  app = createApp({ render: () => h(DevSprintClose, { open: true, board: current, summary, boards, onClosed: closed }) });
  app.mount(host);
  await flush();
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.cards.mockResolvedValue([card(101), card(102), card(103), card(104, { columnId: 2 })]);
  mocks.facts.mockResolvedValue({ velocity: null, returns: [], carries: [{ recordId: 102, count: 2 }] });
  mocks.close.mockResolvedValue({ carriedCards: 1 });
});
afterEach(() => { app?.unmount(); app = null; document.body.replaceChildren(); });

describe('закрытие доски-спринта тем же окном (#428)', () => {
  it('переносит только внутри проекта: сначала следующий спринт, потом остальные доски', () => {
    const boards = [old, foreign, board(13, { kind: 'milestones' }), board(14, { closedAt: '2026-01-01' }), board(5), current, next];
    expect(boardCloseTargets(current, boards).map((t) => t.id)).toEqual([11, 9, 5]);
    expect(nextSprintBoard(current, boards)?.id).toBe(11);
    expect(nextSprintBoard(current, [old, current])).toBeNull();
  });

  it('решение по каждой задаче уходит на сервер вместе с доской', async () => {
    await mount([current, next, foreign]);
    expect(at('sprint-close-headline')?.textContent).toContain('сделано 1 из 4 задач');
    expect(at('sprint-close-row-104')).toBeNull();
    expect(at('sprint-close-backlog-102')?.getAttribute('aria-pressed')).toBe('true');
    expect(at('sprint-close-retro')).toBeNull();
    await click('sprint-close-drop-103');
    await click('sprint-close-reason-outdated-103');
    await click('sprint-close-submit');
    expect(mocks.close).toHaveBeenCalledWith(10, 11, true, expect.arrayContaining([
      { recordId: 101, to: 'sprint' }, { recordId: 102, to: 'backlog' }, { recordId: 103, to: 'drop', reason: 'outdated' },
    ]));
    expect(mocks.success).toHaveBeenCalledWith('Спринт закрыт · в «Релиз 3.7.0» — 1 · в бэклог — 1 · не делаем — 1');
    expect(closed).toHaveBeenCalledOnce();
  });

  it('следующего спринта нет — доску выбирает человек, сама она не подставляется', async () => {
    await mount([current, old]);
    expect(at<HTMLButtonElement>('sprint-close-submit')!.disabled).toBe(true);
    expect(at('sprint-close-problem')?.textContent).toContain('Выберите, на какую доску');
    await click('sprint-close-all-backlog');
    await click('sprint-close-submit');
    expect(mocks.close.mock.calls[0]!.slice(0, 2)).toEqual([10, null]);
  });

  it('других досок нет — остаются «в бэклог» и «не делаем»', async () => {
    await mount([current, foreign]);
    expect(at('sprint-close-no-targets')).not.toBeNull();
    expect(at('sprint-close-sprint-101')).toBeNull();
    expect(at('sprint-close-backlog-101')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('задачи не загрузились — закрыть нельзя', async () => {
    mocks.cards.mockRejectedValue(new Error('сеть'));
    await mount([current, next]);
    expect(at<HTMLButtonElement>('sprint-close-submit')!.disabled).toBe(true);
    expect(at('sprint-close-all-done')).toBeNull();
    expect(at('sprint-close-problem')?.textContent).toContain('Не удалось загрузить задачи');
  });
});
