import { describe, expect, it } from 'vitest';
import { batchSummary, openChildrenIds, mergeRetry } from './batch-report';
import type { BatchResult } from '../api';

const res = (results: BatchResult['results']): BatchResult => ({
  total: results.length, ok: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results,
});

describe('итог пакетной операции (GitLab #87, #119)', () => {
  it('все удачны — успех без причин', () => {
    expect(batchSummary(res([{ op: 'status', ok: true, id: 1 }]), 'Статус изменён'))
      .toEqual({ level: 'success', title: 'Статус изменён: 1', reasons: [] });
  });

  it('отказ называет причину, а не «не удалось: 1»', () => {
    const s = batchSummary(res([{ op: 'status', ok: false, id: 7, error: 'Обращение ведёт Анна — попросите передать его вам' }]), 'Статус изменён');
    expect(s.level).toBe('error');
    expect(s.title).toBe('Статус не изменён: 1');
    expect(s.reasons).toEqual(['#7: Обращение ведёт Анна — попросите передать его вам']);
  });

  it('одинаковые причины собраны в одну строку, список причин ограничен', () => {
    const many = Array.from({ length: 6 }, (_, i) => ({ op: 'status' as const, ok: false, id: i + 1, error: i < 4 ? 'Нет прав на смену статуса' : `Причина ${i}` }));
    const s = batchSummary(res([{ op: 'status', ok: true, id: 99 }, ...many]), 'Статус изменён');
    expect(s.level).toBe('warning');
    expect(s.title).toBe('Статус изменён: 1, не изменён: 6');
    expect(s.reasons[0]).toBe('#1, #2, #3, #4: Нет прав на смену статуса');
    expect(s.reasons).toHaveLength(3);
  });

  it('отказы из-за открытых подзадач отбираются по коду, а не по тексту', () => {
    const r = res([
      { op: 'status', ok: false, id: 5, error: 'У задачи 1 подзадача не завершена', code: 'open_children' },
      { op: 'status', ok: false, id: 6, error: 'Нет прав на смену статуса' },
      { op: 'status', ok: true, id: 8 },
    ]);
    expect(openChildrenIds(r)).toEqual([5]);
  });

  it('повтор с согласием заменяет прежние отказы своими результатами', () => {
    const first = res([
      { op: 'status', ok: false, id: 5, error: 'открытые подзадачи', code: 'open_children' },
      { op: 'status', ok: false, id: 6, error: 'Нет прав на смену статуса' },
      { op: 'status', ok: true, id: 8 },
    ]);
    const merged = mergeRetry(first, res([{ op: 'status', ok: true, id: 5 }]));
    expect(merged.ok).toBe(2);
    expect(merged.failed).toBe(1);
    expect(merged.results.map((r) => [r.id, r.ok])).toEqual([[6, false], [8, true], [5, true]]);
    expect(first.results).toHaveLength(3);
  });
});
