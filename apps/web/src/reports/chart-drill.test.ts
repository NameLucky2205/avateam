import { describe, expect, it } from 'vitest';
import { chartDrillRequest } from './chart-drill';

describe('клик по графику отчёта (GitLab #95)', () => {
  it('столбец «Обработка» открывает записи своей группы', () => {
    expect(chartDrillRequest({ label: 'Обработка', value: 11, color: null, key: 'Обработка' }, 'Статус'))
      .toEqual({ rowKey: 'Обработка', colKey: null, title: 'Статус: Обработка' });
  });

  it('у date-оси ключ — ISO начала периода, подпись — человеческая', () => {
    const req = chartDrillRequest({ label: '01.10.2026', value: 3, color: null, key: '2026-09-30T15:00:00.000Z' }, 'Создана');
    expect(req?.rowKey).toBe('2026-09-30T15:00:00.000Z');
    expect(req?.title).toBe('Создана: 01.10.2026');
  });

  it('группа без значения и ответ без ключа не кликаются', () => {
    expect(chartDrillRequest({ label: '', value: 2, color: null, key: '' }, 'Статус')).toBeNull();
    expect(chartDrillRequest({ label: 'Новая', value: 2, color: null }, 'Статус')).toBeNull();
  });

  it('без подписи оси — только метка', () => {
    expect(chartDrillRequest({ label: 'x', value: 1, color: null, key: 'x' }, '')?.title).toBe('x');
  });
});
