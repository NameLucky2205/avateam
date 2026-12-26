import { describe, expect, it } from 'vitest';
import { bucketsByStatus, cardAmount, isDeleteRequested, cardForecast, dealStage, orderedKanbanStatuses } from './kanban-buckets';

const card = (statusKey: string, amount: unknown, deleteRequestedAt: string | null = null) =>
  ({ statusKey, data: { amount }, deleteRequestedAt });

describe('колонки канбана (GitLab #94)', () => {
  it('Σ колонки не считает карточки «На удаление», но карточка в колонке остаётся', () => {
    const buckets = bucketsByStatus([
      card('new', 100_001),
      card('new', 7_654_321, '2026-10-19T08:00:00Z'),
      card('work', '1500'),
    ]);
    const fresh = buckets.get('new')!;
    expect(fresh.sum).toBe(100_001);
    expect(fresh.count).toBe(2);
    expect(fresh.cards).toHaveLength(2);
    expect(buckets.get('work')!.sum).toBe(1500);
  });

  it('карточка без статуса — в корзине с пустым ключом', () => {
    expect(bucketsByStatus([{ statusKey: null, data: {} }]).get('')!.count).toBe(1);
  });

  it('сумма терпима к строкам и мусору', () => {
    expect(cardAmount({ data: { amount: '250' } })).toBe(250);
    expect(cardAmount({ data: { amount: 'нет' } })).toBe(0);
    expect(cardAmount({ data: {} })).toBe(0);
  });

  it('пометка «На удаление» — по deleteRequestedAt', () => {
    expect(isDeleteRequested({ deleteRequestedAt: '2026-10-19T08:00:00Z' })).toBe(true);
    expect(isDeleteRequested({ deleteRequestedAt: null })).toBe(false);
    expect(isDeleteRequested({})).toBe(false);
  });
});


describe('прогноз сделки и финальные стадии (#60750)', () => {
  it('взвешивает суммы по вероятности и отдельно отмечает неизвестную вероятность', () => {
    const bucket = bucketsByStatus([
      { statusKey: 'work', data: { amount: 100, probability: 20 } },
      { statusKey: 'work', data: { amount: 200, probability: '50' } },
      { statusKey: 'work', data: { amount: 500 } },
      { statusKey: 'work', data: { amount: 900, probability: 100 }, deleteRequestedAt: '2026-10-29' },
    ]).get('work')!;
    expect(bucket.forecast).toBe(120);
    expect(bucket.withoutProbability).toBe(1);
    expect(bucket.sum).toBe(800);
  });

  it('не превращает пропущенную или неверную вероятность в ноль', () => {
    expect(cardForecast({ data: { amount: 100 } })).toBeNull();
    expect(cardForecast({ data: { amount: 100, probability: 101 } })).toBeNull();
    expect(cardForecast({ data: { amount: 100, probability: 0 } })).toBe(0);
    expect(cardForecast({ data: { amount: 100, confidence: 25 } }, 'confidence')).toBe(25);
  });

  it('предпочитает явный исход ключу, закрывает прежние won/lost и не угадывает по подстроке', () => {
    expect(dealStage({ key: 'lost', active: true, outcome: 'won' })).toMatchObject({ active: false, outcome: 'won' });
    expect(dealStage({ key: 'won', active: true, outcome: 'lost' })).toMatchObject({ active: false, outcome: 'lost' });
    expect(dealStage({ key: 'lost', active: true, outcome: null })).toMatchObject({ active: false, outcome: 'lost' });
    expect(dealStage({ key: 'won', active: true }).active).toBe(false);
    expect(dealStage({ key: 'won_next', active: true }).active).toBe(true);
    expect(dealStage({ key: 'archive', active: false }).active).toBe(false);
  });

  it('относит выигранные, проигранные и неактивные стадии в конец без изменения их порядка', () => {
    const input = [
      { key: 'won', position: 0, active: false, outcome: 'won' },
      { key: 'new', position: 2, active: true },
      { key: 'work', position: 3, active: true },
      { key: 'lost', position: 1, active: true, outcome: 'lost' },
    ];
    expect(orderedKanbanStatuses(input).map((status) => status.key)).toEqual(['new', 'work', 'won', 'lost']);
    expect(input[0]!.key).toBe('won');
  });
});
