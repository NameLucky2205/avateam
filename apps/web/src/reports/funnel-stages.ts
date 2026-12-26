/**
 * Стадии воронки сделок: что считать исходом, сколько закрыто, как подписать
 * сумму стадии. Общее для «Обзора» и «Отчёта по воронке» — без Vue, чтобы
 * проверялось тестами.
 */
import type { FunnelStage } from '../api';

/**
 * Исход стадии. Сервер помечает его сам (пометка статуса в конструкторе, иначе
 * ключ won/lost) — и по нему же считает конверсию. Экраны угадывали исход по
 * словам в ключе, и «Успешно» с ключом uspeshno оставалось стадией воронки
 * рядом с процентом, посчитанным без неё. Догадка — только для ответа без
 * поля outcome (старый сервер).
 */
export function stageOutcome(s: FunnelStage): 'won' | 'lost' | null {
  if (s.outcome !== undefined) return s.outcome ?? null;
  const k = s.statusKey.toLowerCase();
  if (k.includes('won') || k.includes('success') || k.includes('выигр')) return 'won';
  if (k.includes('lost') || k.includes('lose') || k.includes('fail') || k.includes('проигр') || k.includes('отказ')) return 'lost';
  return null;
}

/** Старые ответы без active считаем рабочими, если у стадии нет исхода. */
export function openStages(byStatus: readonly FunnelStage[]): FunnelStage[] {
  return byStatus.filter((s) => s.active !== false && stageOutcome(s) == null);
}

/** Один исход может быть указан у нескольких стадий, включая неактивные. */
export function outcomeTotals(byStatus: readonly FunnelStage[]) {
  const empty = () => ({ configured: false, count: 0, sum: 0, withAmount: 0 });
  const totals = { won: empty(), lost: empty() };
  for (const stage of byStatus) {
    const outcome = stageOutcome(stage);
    if (!outcome) continue;
    const total = totals[outcome];
    total.configured = true;
    total.count += stage.count;
    total.sum += stage.sum;
    total.withAmount += stage.withAmount ?? stage.count;
  }
  const closed = totals.won.count + totals.lost.count;
  const share = (total: typeof totals.won) => ({
    ...total, percent: closed ? total.count * 100 / closed : null,
  });
  return { won: share(totals.won), lost: share(totals.lost), closed };
}

/** Выиграно и закрыто всего: на этих числах стоит «доля выигранных». */
export function outcomeCounts(byStatus: readonly FunnelStage[]): { won: number; lost: number; closed: number } {
  const { won, lost, closed } = outcomeTotals(byStatus);
  return { won: won.count, lost: lost.count, closed };
}

/**
 * Сумма стадии: «—», если ни у одной сделки стадии суммы нет. «0 ₽» у стадии
 * с 50 сделками без сумм читался как «денег нет», а на деле их не вносили
 * (жучок №115).
 */
export function stageSumLabel(s: Pick<FunnelStage, 'sum' | 'withAmount'>, format: (n: number) => string): string {
  return s.withAmount === 0 ? '—' : format(s.sum);
}

/**
 * Переход между соседними стадиями: сколько из дошедших до стадии ушли
 * дальше. Истории стадий нет, поэтому «дошедшие до стадии» — сделки на ней,
 * на стадиях ниже и выигранные (воронка линейная: дальше без этой стадии не
 * попасть). Проигранные не учитываются — где их потеряли, неизвестно.
 *
 * Было (жучок №120): отношение соседних столбцов по текущему числу сделок —
 * «Обработка 625%» и «Коммерческое предложение 0%», потому что следующая
 * стадия пуста. Доля всегда от 0 до 100%.
 * Результат — по числу переходов (stages.length − 1); null — до стадии никто
 * не дошёл.
 */
export function stageConversions(stages: readonly FunnelStage[], won: number): Array<{ percent: number | null; next: number; reached: number }> {
  const reached: number[] = [];
  let tail = won;
  for (let i = stages.length - 1; i >= 0; i -= 1) {
    tail += stages[i]!.count;
    reached[i] = tail;
  }
  return stages.slice(0, -1).map((_, i) => {
    const here = reached[i]!;
    const next = reached[i + 1]!;
    return { percent: here > 0 ? Math.round((next / here) * 100) : null, next, reached: here };
  });
}
