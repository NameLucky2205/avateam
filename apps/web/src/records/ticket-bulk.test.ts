// Массовое «Взять» в списке обращений (AVA-61486): берём по одному через тот
// же /take, что у кнопки в строке, и честно говорим, что не взялось и почему.
import { describe, expect, it, vi } from 'vitest';
import type { RecordFull } from '../api';
import { bulkSpamSummary, bulkTakeSummary, spamableIds, takeTickets, takeableIds } from './ticket-bulk';

const NOW = new Date('2026-11-22T12:00:00Z');
const row = (id: number, over: Partial<RecordFull> = {}) => ({
  id, objectTypeKey: 'ticket', statusKey: 'new', assignees: [], takenAt: null, takenBy: null,
  createdAt: '2026-11-22T09:00:00Z', data: {}, ...over,
}) as RecordFull;

describe('takeableIds — что из выбранного можно взять', () => {
  it('только ничьи открытые обращения из выбранных, в порядке списка', () => {
    const rows = [
      row(1),
      row(2, { assignees: [{ id: 9, name: 'Борис', role: 'assignee' }] as RecordFull['assignees'] }),
      row(3, { statusKey: 'closed' }),
      row(4),
      row(5),
    ];
    expect(takeableIds(rows, new Set([5, 1, 2, 3]), NOW)).toEqual([1, 5]);
  });
});

describe('takeTickets — берёт по одному', () => {
  it('идёт по очереди и собирает отказы с причиной сервера, не прерываясь', async () => {
    const order: number[] = [];
    const take = vi.fn(async (id: number) => {
      order.push(id);
      if (id === 2) throw new Error('Обращение уже взял в работу: Борис');
      return { alreadyTaken: false };
    });
    const result = await takeTickets([1, 2, 3], take);
    expect(order).toEqual([1, 2, 3]);
    expect(result).toEqual({ taken: [1, 3], failed: [{ id: 2, reason: 'Обращение уже взял в работу: Борис' }] });
  });

  it('непонятная ошибка — общая причина, а не пустота', async () => {
    const result = await takeTickets([4], async () => { throw 'boom'; });
    expect(result.failed).toEqual([{ id: 4, reason: 'Не удалось взять обращение' }]);
  });
});

describe('bulkTakeSummary — итог одним сообщением', () => {
  it('считает назначение с несостоявшимся переходом отдельно от отказов', async () => {
    const result = await takeTickets([1, 2], async id => ({
      statusWarning: id === 1 ? 'Статус остался «Новое»' : null,
    }));
    expect(result.taken).toEqual([1, 2]);
    expect(bulkTakeSummary(result)).toEqual({
      level: 'warning', title: 'Назначено вам 2 из 2. Без перехода в работу — 1', reasons: ['№1: Статус остался «Новое»'],
    });
  });
  it('всё взялось — успех с числом', () => {
    expect(bulkTakeSummary({ taken: [1, 2, 3], failed: [] })).toEqual({ level: 'success', title: 'Взято 3 обращения', reasons: [] });
    expect(bulkTakeSummary({ taken: [1], failed: [] }).title).toBe('Взято 1 обращение');
    expect(bulkTakeSummary({ taken: [1, 2, 3, 4, 5], failed: [] }).title).toBe('Взято 5 обращений');
  });

  it('часть не взялась — предупреждение «N из M» и причина у каждого номера', () => {
    const summary = bulkTakeSummary({ taken: [1], failed: [{ id: 2, reason: 'Обращение уже взял в работу: Борис' }] });
    expect(summary).toEqual({
      level: 'warning', title: 'Взято 1 из 2 обращений', reasons: ['№2: Обращение уже взял в работу: Борис'],
    });
  });

  it('ничего не взялось — ошибка; длинный список причин сокращается', () => {
    const failed = [1, 2, 3, 4, 5, 6, 7].map((id) => ({ id, reason: 'Обращение уже закрыто' }));
    const summary = bulkTakeSummary({ taken: [], failed });
    expect(summary.level).toBe('error');
    expect(summary.title).toBe('Не удалось взять 7 обращений');
    expect(summary.reasons).toHaveLength(6);
    expect(summary.reasons[5]).toBe('и ещё 2');
  });
});

describe('«Спам N» — что из выбранного можно закрыть как спам (23.11.2026)', () => {
  const ANNA = { id: 7, role: 'member' as const, isStaff: true };
  const rows = [
    row(1),
    row(2, { assignees: [{ id: 9, name: 'Борис', role: 'assignee' }] as RecordFull['assignees'] }),
    row(3, { statusKey: 'closed' }),
    row(4, { assignees: [{ id: 7, name: 'Анна', role: 'assignee' }] as RecordFull['assignees'] }),
    row(5, { objectTypeKey: 'task' }),
  ];

  it('открытые обращения, которые сотрудник вправе вести: ничьи и свои', () => {
    expect(spamableIds(rows, new Set([1, 2, 3, 4, 5]), ANNA)).toEqual([1, 4]);
  });

  it('владельцу и администратору — и чужие; внешней учётке — ничего', () => {
    expect(spamableIds(rows, new Set([1, 2, 3]), { ...ANNA, role: 'admin' })).toEqual([1, 2]);
    expect(spamableIds(rows, new Set([1, 2]), { ...ANNA, isStaff: false })).toEqual([]);
    expect(spamableIds(rows, new Set([1]), null)).toEqual([]);
  });

  it('итог одним уведомлением, как у «Взять»', () => {
    expect(bulkSpamSummary({ taken: [1, 2, 3], failed: [] }))
      .toEqual({ level: 'success', title: 'Закрыто как спам: 3 обращения', reasons: [] });
    expect(bulkSpamSummary({ taken: [1], failed: [{ id: 2, reason: 'Обращение ведёт Борис' }] }))
      .toEqual({ level: 'warning', title: 'Закрыто как спам: 1 из 2 обращений', reasons: ['№2: Обращение ведёт Борис'] });
    expect(bulkSpamSummary({ taken: [], failed: [{ id: 2, reason: 'нет прав' }] }).title).toBe('Не удалось закрыть как спам 1 обращение');
  });
});
