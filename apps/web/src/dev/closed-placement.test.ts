import { describe, expect, test, vi } from 'vitest';
import {
  choiceLabel, closedPlacementChoices, closedPlacementNotice, columnForStatus, moveWithReopenConsent,
} from './closed-placement';

describe('перенос с согласием на возврат в работу', () => {
  const closed = () => Object.assign(new Error('Задача «Выполнена»: в колонке «Бэклог» она вернётся в работу.'), {
    status: 409, code: 'closed_task',
  });

  test('сервер не возражает — переносим один раз, ни о чём не спрашиваем', async () => {
    const move = vi.fn().mockResolvedValue({});
    const ask = vi.fn();
    await expect(moveWithReopenConsent(move, ask)).resolves.toBe(true);
    expect(move).toHaveBeenCalledTimes(1);
    expect(ask).not.toHaveBeenCalled();
  });

  test('closed_task — спрашиваем словами сервера и повторяем с reopen', async () => {
    const move = vi.fn().mockRejectedValueOnce(closed()).mockResolvedValueOnce({});
    const ask = vi.fn().mockReturnValue(true);
    await expect(moveWithReopenConsent(move, ask)).resolves.toBe(true);
    expect(ask).toHaveBeenCalledWith(expect.stringContaining('вернётся в работу'), 'reopen');
    expect(move).toHaveBeenLastCalledWith({ reopen: true });
  });

  test('человек отказался — второго запроса нет', async () => {
    const move = vi.fn().mockRejectedValueOnce(closed());
    await expect(moveWithReopenConsent(move, () => false)).resolves.toBe(false);
    expect(move).toHaveBeenCalledTimes(1);
  });

  test('прочие 409 («Задача уже перенесена») — не наш вопрос, ошибка уходит дальше', async () => {
    const other = Object.assign(new Error('Задача уже перенесена'), { status: 409 });
    const ask = vi.fn();
    await expect(moveWithReopenConsent(vi.fn().mockRejectedValue(other), ask)).rejects.toBe(other);
    expect(ask).not.toHaveBeenCalled();
  });

  // GitLab #107: в полную колонку — вопрос о лимите и повтор с overWip.
  const wip = () => Object.assign(new Error('В колонке «В работе» уже 1 при пределе 1. Положить сверх предела?'), {
    status: 409, code: 'wip_limit',
  });

  test('wip_limit — спрашиваем о лимите и повторяем с overWip', async () => {
    const move = vi.fn().mockRejectedValueOnce(wip()).mockResolvedValueOnce({});
    const ask = vi.fn().mockReturnValue(true);
    await expect(moveWithReopenConsent(move, ask)).resolves.toBe(true);
    expect(ask).toHaveBeenCalledWith(expect.stringContaining('при пределе 1'), 'wip');
    expect(move).toHaveBeenLastCalledWith({ overWip: true });
  });

  test('закрытая задача в полную колонку — два вопроса, согласия складываются', async () => {
    const move = vi.fn()
      .mockRejectedValueOnce(closed())
      .mockRejectedValueOnce(wip())
      .mockResolvedValueOnce({});
    const ask = vi.fn().mockReturnValue(true);
    await expect(moveWithReopenConsent(move, ask)).resolves.toBe(true);
    expect(ask.mock.calls.map((c) => c[1])).toEqual(['reopen', 'wip']);
    expect(move).toHaveBeenLastCalledWith({ reopen: true, overWip: true });
  });

  test('отказ на вопрос о лимите — карточка не переносится', async () => {
    const move = vi.fn().mockRejectedValueOnce(wip());
    await expect(moveWithReopenConsent(move, () => false)).resolves.toBe(false);
    expect(move).toHaveBeenCalledTimes(1);
  });

  test('сервер повторил тот же отказ после согласия — ошибка уходит дальше, без зацикливания', async () => {
    const err = wip();
    const move = vi.fn().mockRejectedValue(err);
    await expect(moveWithReopenConsent(move, () => true)).rejects.toBe(err);
    expect(move).toHaveBeenCalledTimes(2);
  });
});

/*
 * Жучки №148, №158: выполненная #60732, добавленная в Backlog, молча стала
 * «Новой». Здесь — что предложить человеку до того, как это случится.
 */
const backlog = { id: 1, name: 'Backlog', statusKey: 'new' };
const inWork = { id: 2, name: 'В работе', statusKey: 'in_progress' };
const ready = { id: 4, name: 'Готово', statusKey: 'done' };
const columns = [backlog, inWork, ready];

const done = { statusKey: 'done', statusName: 'Выполнена', statusActive: false };

describe('выбор колонки для закрытой задачи', () => {
  test('выполненная в Backlog: сначала «Готово», затем осознанный возврат в работу', () => {
    expect(closedPlacementChoices(done, backlog, columns)).toEqual([
      { kind: 'matching', column: ready },
      { kind: 'reopen', column: backlog },
    ]);
  });

  test('в «Готово» — спрашивать не о чем', () => {
    expect(closedPlacementChoices(done, ready, columns)).toBeNull();
  });

  test('рабочая задача — спрашивать не о чем', () => {
    expect(closedPlacementChoices({ ...done, statusKey: 'new', statusActive: true }, backlog, columns)).toBeNull();
  });

  test('колонка без статуса статус не меняет — спрашивать не о чем', () => {
    expect(closedPlacementChoices(done, { id: 9, name: 'Идеи', statusKey: null }, columns)).toBeNull();
  });

  test('на доске нет колонки её статуса — только возврат в работу', () => {
    expect(closedPlacementChoices(done, backlog, [backlog, inWork])).toEqual([{ kind: 'reopen', column: backlog }]);
  });

  test('статус ведёт другая доска — вместо возврата «всё равно сюда», статус не изменится', () => {
    expect(closedPlacementChoices({ ...done, placed: true }, backlog, columns)).toEqual([
      { kind: 'matching', column: ready },
      { kind: 'keep', column: backlog },
    ]);
  });

  test('колонка статуса — первая по порядку доски', () => {
    expect(columnForStatus([backlog, ready, { id: 5, name: 'Архив', statusKey: 'done' }], 'done')).toBe(ready);
  });
});

describe('слова для человека', () => {
  test('кнопки говорят, что случится', () => {
    expect(choiceLabel({ kind: 'matching', column: ready })).toBe('Положить в «Готово»');
    expect(choiceLabel({ kind: 'reopen', column: backlog })).toBe('Вернуть в работу — в «Backlog»');
    expect(choiceLabel({ kind: 'keep', column: backlog })).toBe('Всё равно в «Backlog»');
  });

  test('пояснение называет статус и последствие', () => {
    expect(closedPlacementNotice(done, backlog)).toBe('Задача «Выполнена». В колонке «Backlog» она вернётся в работу.');
    expect(closedPlacementNotice({ ...done, placed: true }, backlog)).toContain('останется «Выполнена»');
  });
});
