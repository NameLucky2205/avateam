/**
 * Геометрия графика сгорания спринта.
 *
 * Было (аудит QA 16.10.2026, M13): сервер отдаёт точки только до сегодняшнего
 * дня — будущих данных нет, — а фронт растягивал их на всю ширину графика.
 * Посередине спринта «сделано» доезжало до правого края, а идеальная линия
 * (от начала к концу спринта) к сегодняшнему дню показывала 100 %: по графику
 * спринт всегда выглядел законченным.
 *
 * Стало: горизонтальный масштаб — дни от startsOn до endsOn. Точка дня
 * встаёт на своё место, и пустой хвост справа честно показывает, сколько
 * спринта ещё впереди. У доски без дат масштаб — от первой до последней
 * точки, как раньше: плана нет, растягивать нечего.
 *
 * Чистые функции, проверяются тестами (burn-chart.test.ts).
 */

export interface BurnPoint { date: string; done: number }

export interface BurnInput {
  burn: readonly BurnPoint[];
  totalPoints: number;
  startsOn: string | null;
  endsOn: string | null;
}

export interface ChartSize { width: number; height: number }

export interface BurnDomain { from: string; to: string }

const DAY_MS = 24 * 60 * 60 * 1000;
const DAY_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** Номер дня с эпохи по календарной дате «ГГГГ-ММ-ДД»; null для мусора. */
function dayNumber(date: string): number | null {
  if (!DAY_ONLY.test(date)) return null;
  const [y, m, d] = date.split('-').map(Number);
  const t = Date.UTC(y!, m! - 1, d!);
  return Number.isFinite(t) ? Math.round(t / DAY_MS) : null;
}

/** Границы оси X: сроки спринта, а без них — первая и последняя точки. */
export function burnDomain(input: BurnInput): BurnDomain | null {
  const first = input.burn[0]?.date;
  const last = input.burn[input.burn.length - 1]?.date;
  const from = input.startsOn ?? first;
  const to = input.endsOn ?? last;
  if (!from || !to) return null;
  const a = dayNumber(from);
  const b = dayNumber(to);
  if (a === null || b === null || b < a) return null;
  return { from, to };
}

export type BurnMetric = 'done' | 'remaining';

/** Дневной остаток равен объёму спринта за вычетом выполненных к этому дню очков. */
export function burnPath(input: BurnInput, size: ChartSize, metric: BurnMetric): string {
  const domain = burnDomain(input);
  if (!domain || input.burn.length === 0) return '';
  const start = dayNumber(domain.from)!;
  const span = dayNumber(domain.to)! - start;
  const max = input.totalPoints > 0 ? input.totalPoints : 1;
  const parts: string[] = [];
  for (const p of input.burn) {
    const day = dayNumber(p.date);
    if (day === null) continue;
    const share = span > 0 ? (day - start) / span : 0;
    const x = Math.min(Math.max(share, 0), 1) * size.width;
    const done = Math.max(0, Math.min(p.done, max)) / max;
    const y = (metric === 'remaining' ? done : 1 - done) * size.height;
    parts.push(`${parts.length === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`);
  }
  return parts.join(' ');
}

/** Равномерное выполнение по плану можно показать только при наличии обеих дат. */
export function idealPath(input: BurnInput, size: ChartSize, metric: BurnMetric = 'done'): string {
  if (!input.startsOn || !input.endsOn) return '';
  if (!burnDomain(input)) return '';
  return metric === 'remaining' ? `M0,0 L${size.width},${size.height}` : `M0,${size.height} L${size.width},0`;
}
