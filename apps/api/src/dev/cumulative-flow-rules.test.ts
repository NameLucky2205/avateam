import { describe, expect, it } from 'vitest';
import { buildCumulativeFlow } from './cumulative-flow-rules.js';

describe('накопительная диаграмма потока', () => {
  it('расхождение с последним событием не выдаёт старый этап за достоверную историю', () => {
    const points = buildCumulativeFlow([{ recordId: 1, at: '2026-10-01T09:00:00Z', stage: 'backlog' }],
      [{ recordId: 1, stage: 'active', addedAt: '2026-10-01T09:00:00Z' }],
      ['2026-10-01', '2026-10-02', '2026-10-03'], 'UTC', new Date('2026-10-03T12:00:00Z'));
    expect(points[1]!.counts.unknown).toBe(1);
    expect(points[2]!.counts.active).toBe(1);
  });
  it('учитывает перенос, снятие и повторное добавление карточки', () => {
    const points = buildCumulativeFlow([
      { recordId: 1, at: '2026-10-01T00:00:00Z', stage: 'backlog' },
      { recordId: 1, at: '2026-10-02T00:00:00Z', stage: 'active' },
      { recordId: 2, at: '2026-10-02T01:00:00Z', stage: 'backlog' },
      { recordId: 1, at: '2026-10-03T00:00:00Z', stage: null },
      { recordId: 1, at: '2026-10-04T00:00:00Z', stage: 'done' },
    ], [{ recordId: 1, stage: 'done', addedAt: '2026-10-04T00:00:00Z' },
      { recordId: 2, stage: 'backlog', addedAt: '2026-10-02T01:00:00Z' }],
    ['2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04'], 'UTC', new Date('2026-10-04T10:00:00Z'));
    expect(points.map((point) => point.total)).toEqual([1, 2, 1, 2]);
    expect(points[1]!.counts.active).toBe(1);
    expect(points[3]!.counts.done).toBe(1);
  });

  it('не придумывает историю импортированной карточки и использует пояс организации', () => {
    const points = buildCumulativeFlow([], [{ recordId: 1, stage: 'done', addedAt: '2026-10-01T16:00:00Z' }],
      ['2026-10-01', '2026-10-02', '2026-10-03'], 'Asia/Yakutsk', new Date('2026-10-03T01:00:00Z'));
    expect(points[0]!.total).toBe(0);
    expect(points[1]!.counts.unknown).toBe(1);
    expect(points[2]!.counts.done).toBe(1);
  });
});
