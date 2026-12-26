import { describe, expect, it } from 'vitest';
import type { FunnelStage } from '../api';
import { openStages, outcomeCounts, outcomeTotals, stageConversions, stageOutcome, stageSumLabel } from './funnel-stages';

const stage = (statusKey: string, count: number, patch: Partial<FunnelStage> = {}): FunnelStage =>
  ({ statusKey, statusName: statusKey, color: '', count, sum: 0, withAmount: 0, ...patch });

describe('стадии воронки', () => {
  it('исход — по пометке сервера, а не по словам в ключе', () => {
    expect(stageOutcome(stage('uspeshno', 2, { outcome: 'won' }))).toBe('won');
    expect(stageOutcome(stage('lost_reason', 1, { outcome: null }))).toBeNull();
    // ответ без поля outcome — догадка по ключу
    expect(stageOutcome({ statusKey: 'lost', statusName: '', color: '', count: 1, sum: 0 })).toBe('lost');
  });

  it('в работе — стадии без исхода; закрыто — выигранные и проигранные', () => {
    const list = [stage('new', 116, { outcome: null }), stage('uspeshno', 2, { outcome: 'won' }), stage('neuspeshno', 1, { outcome: 'lost' })];
    expect(openStages(list).map((s) => s.statusKey)).toEqual(['new']);
    expect(outcomeCounts(list)).toEqual({ won: 2, lost: 1, closed: 3 });
  });

  it('исключает неактивную стадию без исхода и сохраняет старые ответы без active', () => {
    const list = [
      stage('archive', 47, { active: false, outcome: null }),
      stage('new', 3), stage('offer', 2, { active: true }),
    ];
    expect(openStages(list).map((s) => s.statusKey)).toEqual(['new', 'offer']);
    expect(outcomeCounts(list)).toEqual({ won: 0, lost: 0, closed: 0 });
  });

  it('суммирует все стадии каждого исхода, в том числе для долей и перехода дальше', () => {
    const list = [
      stage('new', 6), stage('offer', 2),
      stage('signed', 1, { outcome: 'won', sum: 100, withAmount: 1 }),
      stage('paid', 3, { active: false, outcome: 'won', sum: 500, withAmount: 2 }),
      stage('cancelled', 2, { outcome: 'lost', sum: 50, withAmount: 1 }),
      stage('lost', 4, { active: false, sum: 350, withAmount: 4 }),
    ];
    const totals = outcomeTotals(list);
    expect(totals.won).toEqual({ configured: true, count: 4, sum: 600, withAmount: 3, percent: 40 });
    expect(totals.lost).toEqual({ configured: true, count: 6, sum: 400, withAmount: 5, percent: 60 });
    expect(outcomeCounts(list)).toEqual({ won: 4, lost: 6, closed: 10 });
    expect(stageConversions(openStages(list), totals.won.count)).toEqual([{ reached: 12, next: 6, percent: 50 }]);
  });

  it('не заменяет отсутствующие суммы или проценты нулём', () => {
    const none = outcomeTotals([stage('won', 0)]);
    expect(none.won.percent).toBeNull();
    expect(none.lost.configured).toBe(false);
    const totals = outcomeTotals([stage('won', 2), stage('lost', 1, { withAmount: 1 })]);
    expect(stageSumLabel(totals.won, String)).toBe('—');
    expect(stageSumLabel(totals.lost, String)).toBe('0');
  });

  // Жучок №115: «0 ₽» у стадий, где суммы не внесены вовсе.
  it('сумма стадии без единой суммы — прочерк, а не ноль', () => {
    const fmt = (n: number) => `${n} ₽`;
    expect(stageSumLabel(stage('new', 50, { withAmount: 0 }), fmt)).toBe('—');
    expect(stageSumLabel(stage('new', 50, { withAmount: 1, sum: 0 }), fmt)).toBe('0 ₽');
  });
});

// Жучок №120: «Обработка 625%», «Коммерческое предложение 0%» — отношение соседних столбцов.
describe('переход между стадиями', () => {
  it('доля дошедших дальше: следующие стадии и выигранные, не больше 100%', () => {
    const stages = [stage('new', 40), stage('processing', 8), stage('offer', 50), stage('demo', 0), stage('talks', 10)];
    const steps = stageConversions(stages, 2);
    expect(steps.map((s) => s.percent)).toEqual([64, 89, 19, 100]);
    expect(steps.every((s) => (s.percent ?? 0) <= 100)).toBe(true);
    expect(steps[0]).toMatchObject({ reached: 110, next: 70 });
  });
  it('пустая воронка — процента нет', () => {
    expect(stageConversions([stage('new', 0), stage('offer', 0)], 0)).toEqual([{ percent: null, next: 0, reached: 0 }]);
  });
});
