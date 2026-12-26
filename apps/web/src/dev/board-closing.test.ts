import { describe, expect, it } from 'vitest';
import { closingView } from './board-closing';
import type { BoardClosing } from '../api';

const closing = (over: Partial<BoardClosing> = {}): BoardClosing => ({
  closedAt: '2026-10-21T02:00:00.000Z',
  result: null,
  openCards: 0,
  cancelledCards: 3,
  movedTo: [],
  ...over,
});

describe('подписи закрытой доски (GitLab #139)', () => {
  it('доска «В архив» — честно говорит, что итог не записан', () => {
    const view = closingView(closing(), 103);
    expect(view.title).toMatch(/^Доска закрыта \d{1,2} окт\. 2026/);
    expect(view.result).toContain('Итог спринта не записан');
    expect(view.result).not.toContain('уже вошёл');
  });

  it('вместо «0» — сколько задач и каких: 103 = 100 выполнено + 3 отменено', () => {
    expect(closingView(closing(), 103).now).toBe('Сейчас на доске задач: 103 — выполнено 100, отменено 3, открыто 0.');
  });

  it('закрытая «Закрыть спринт» — итог из снимка с переносом и целью', () => {
    const view = closingView(closing({
      result: { plannedPoints: 21, donePoints: 13.5, plannedCards: 12, doneCards: 9, carriedCards: 3, goalAchieved: true },
    }), 12);
    expect(view.result).toBe('Итог спринта: выполнено 9 из 12 задач, 13.5 из 21 оч. Незакрытых перенесено: 3. Цель достигнута.');
  });

  it('без переноса и без отметки цели — лишнего не пишем', () => {
    const view = closingView(closing({
      result: { plannedPoints: 0, donePoints: 0, plannedCards: 4, doneCards: 4, carriedCards: 0, goalAchieved: null },
    }), 4);
    expect(view.result).toBe('Итог спринта: выполнено 4 из 4 задач, 0 из 0 оч.');
  });

  it('участнику на доске ничего не видно — так и говорим, а не «пусто»', () => {
    expect(closingView(closing({ cancelledCards: 0 }), 0).now).toContain('нет задач, видимых вам');
  });
});
