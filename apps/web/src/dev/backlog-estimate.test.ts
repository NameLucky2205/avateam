import { describe, expect, it } from 'vitest';
import type { BacklogItem } from '../api';
import type { BacklogGroup } from './backlog-rows';
import {
  bulkEstimateScale,
  groupToExpandForNext,
  MAX_ESTIMATE_POINTS,
  nextTaskId,
  parseBacklogEstimate,
  parseQuickKey,
  quickEstimatePresets,
  visibleQueueIds,
} from './backlog-estimate';

const stubItem = (id: number, boardId = 1): BacklogItem => ({ id, boardId } as BacklogItem);

describe('быстрая оценка бэклога (GitLab #442)', () => {
  it('строит пресеты под каждую шкалу', () => {
    expect(quickEstimatePresets('tshirt')).toEqual([
      { key: '1', label: 'XS', points: 1 },
      { key: '2', label: 'S', points: 2 },
      { key: '3', label: 'M', points: 3 },
      { key: '4', label: 'L', points: 5 },
      { key: '5', label: 'XL', points: 8 },
    ]);
    expect(quickEstimatePresets('fibonacci').map((p) => p.points)).toEqual([1, 2, 3, 5, 8, 13, 21]);
    expect(quickEstimatePresets('number').map((p) => p.points)).toEqual([1, 2, 3, 5, 8, 13]);
  });

  it('выбирает общую шкалу пачки и замечает смешение шкал', () => {
    const scaleOf = (i: BacklogItem) => (i.boardId === 2 ? 'tshirt' : 'fibonacci');
    expect(bulkEstimateScale([stubItem(1, 2), stubItem(2, 2)], scaleOf)).toEqual({ scale: 'tshirt', mixed: false });
    expect(bulkEstimateScale([stubItem(1, 1), stubItem(2, 2)], scaleOf)).toEqual({ scale: 'number', mixed: true });
    expect(bulkEstimateScale([], scaleOf)).toEqual({ scale: 'number', mixed: false });
  });

  it('вычисляет следующую задачу при обходе списка и при удалении из фильтра «Без оценки»', () => {
    expect(nextTaskId([10, 20, 30], 10, 1, false)).toBe(20);
    expect(nextTaskId([10, 20, 30], 30, 1, false)).toBe(30);
    expect(nextTaskId([10, 20, 30], 20, -1, false)).toBe(10);
    expect(nextTaskId([10, 20, 30], 10, -1, false)).toBe(10);
    expect(nextTaskId([10, 20, 30], 20, 1, true)).toBe(30);
    expect(nextTaskId([10, 20, 30], 30, 1, true)).toBe(20);
    expect(nextTaskId([10], 10, 1, true)).toBeNull();
    expect(nextTaskId([], null, 1, false)).toBeNull();
  });

  it('собирает видимые id по лимитам и подсказывает группу к дораскрытию на границе страницы', () => {
    const groups: BacklogGroup[] = [
      { key: 'm1', kind: 'milestone', milestone: null, items: [stubItem(1), stubItem(2), stubItem(3)] },
      { key: 'none', kind: 'none', milestone: null, items: [stubItem(4)] },
    ];
    const limitOf = (k: string) => (k === 'm1' ? 2 : 50);
    expect(visibleQueueIds(groups, limitOf)).toEqual([1, 2, 4]);
    expect(groupToExpandForNext(groups, limitOf, 2)).toBe('m1');
    expect(groupToExpandForNext(groups, limitOf, 1)).toBeNull();
    expect(groupToExpandForNext(groups, limitOf, 4)).toBeNull();
  });

  it('разбирает горячие клавиши для оценки, навигации и выхода', () => {
    expect(parseQuickKey('3', 'tshirt')).toEqual({ kind: 'estimate', points: 3 });
    expect(parseQuickKey('6', 'tshirt')).toBeNull();
    expect(parseQuickKey('7', 'fibonacci')).toEqual({ kind: 'estimate', points: 21 });
    expect(parseQuickKey('4', 'number')).toEqual({ kind: 'estimate', points: 5 });
    expect(parseQuickKey('Backspace', 'number')).toEqual({ kind: 'estimate', points: null });
    expect(parseQuickKey('Delete', 'tshirt')).toEqual({ kind: 'estimate', points: null });
    expect(parseQuickKey('ArrowDown', 'number')).toEqual({ kind: 'move', dir: 1 });
    expect(parseQuickKey('j', 'number')).toEqual({ kind: 'move', dir: 1 });
    expect(parseQuickKey('о', 'number')).toEqual({ kind: 'move', dir: 1 });
    expect(parseQuickKey('ArrowUp', 'number')).toEqual({ kind: 'move', dir: -1 });
    expect(parseQuickKey('k', 'number')).toEqual({ kind: 'move', dir: -1 });
    expect(parseQuickKey('л', 'number')).toEqual({ kind: 'move', dir: -1 });
    expect(parseQuickKey('Escape', 'number')).toEqual({ kind: 'exit' });
    expect(parseQuickKey('a', 'number')).toBeNull();
  });

  it('ограничивает пользовательский ввод оценки диапазоном 0..999', () => {
    expect(parseBacklogEstimate('0', 'number')).toBe(0);
    expect(parseBacklogEstimate(String(MAX_ESTIMATE_POINTS), 'number')).toBe(999);
    expect(parseBacklogEstimate('1000', 'number')).toBe('invalid');
    expect(parseBacklogEstimate('-2', 'number')).toBe('invalid');
    expect(parseBacklogEstimate('abc', 'number')).toBe('invalid');
    expect(parseBacklogEstimate('', 'number')).toBeNull();
  });
});
