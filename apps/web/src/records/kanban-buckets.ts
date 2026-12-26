import { decimalOrNull } from '@avateam/shared';

/**
 * Разбор карточек канбана по колонкам — один проход по массиву.
 *
 * Сумма колонки («Σ») не берёт карточки «На удаление» (0175): в колонке
 * «Новая» Σ включала сделку на 7 654 321 ₽, которую уже попросили удалить,
 * а воронка и Обзор рядом её не считали (GitLab #94). Сама карточка в колонке
 * остаётся — с пометкой, чтобы её можно было найти и разобрать.
 */
export interface BucketCard {
  statusKey: string | null;
  data: Record<string, unknown>;
  deleteRequestedAt?: string | null;
}

export interface StatusBucket<C> {
  cards: C[];
  count: number;
  sum: number;
  forecast: number | null;
  withoutProbability: number;
}

/*
 * Сумма сделки карточки — тем же правилом, что «Пайплайн», воронка и «Обзор»
 * (amount-sql.ts ↔ decimal.ts). Было: Number(raw) без предела — сделка на
 * 1,2·10¹⁵ ₽ попадала в Σ колонки, но не в «Пайплайн» шапки (GitLab #92).
 * Не число — 0: в сумму не идёт, как NULL в SUM.
 */
export function cardAmount(card: Pick<BucketCard, 'data'>): number {
  return decimalOrNull(card.data?.amount) ?? 0;
}

/** Карточка поставлена «На удаление» — в итогах не считается. */
export function isDeleteRequested(card: Pick<BucketCard, 'deleteRequestedAt'>): boolean {
  return Boolean(card.deleteRequestedAt);
}

/** Вероятность 0 — известный нулевой прогноз; пустое значение — неизвестность. */
export function cardForecast(card: Pick<BucketCard, 'data'>, probabilityKey = 'probability'): number | null {
  const probability = decimalOrNull(card.data?.[probabilityKey]);
  const amount = decimalOrNull(card.data?.amount);
  if (amount == null || probability == null || probability < 0 || probability > 100) return null;
  return amount * probability / 100;
}

/** Исход из конструктора важнее прежнего ключа. Применяется только к сделкам. */
export function dealStage<T extends { key: string; active: boolean; outcome?: 'won' | 'lost' | null }>(status: T) {
  const outcome = status.outcome ?? (status.key === 'won' || status.key === 'lost' ? status.key : null);
  return { ...status, outcome, active: status.active && !outcome };
}

/** Финальные стадии остаются доступны для просмотра и переноса, но идут после рабочих. */
export function orderedKanbanStatuses<T extends { position: number; active: boolean; outcome?: string | null }>(statuses: readonly T[]): T[] {
  const final = (status: T): number => !status.active || status.outcome === 'won' || status.outcome === 'lost' ? 1 : 0;
  return [...statuses].sort((a, b) => final(a) - final(b) || a.position - b.position);
}

export function bucketsByStatus<C extends BucketCard>(cards: readonly C[], probabilityKey = 'probability'): Map<string, StatusBucket<C>> {
  const map = new Map<string, StatusBucket<C>>();
  for (const c of cards) {
    const key = c.statusKey ?? '';
    const prev = map.get(key) ?? { cards: [], count: 0, sum: 0, forecast: null, withoutProbability: 0 };
    const included = !isDeleteRequested(c);
    const forecast = included ? cardForecast(c, probabilityKey) : null;
    prev.cards.push(c);
    map.set(key, {
      cards: prev.cards,
      count: prev.count + 1,
      sum: prev.sum + (included ? cardAmount(c) : 0),
      forecast: forecast == null ? prev.forecast : (prev.forecast ?? 0) + forecast,
      withoutProbability: prev.withoutProbability + (included && cardAmount(c) > 0 && forecast == null ? 1 : 0),
    });
  }
  return map;
}
