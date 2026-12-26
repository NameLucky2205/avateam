/**
 * Автораспределение обращений по нагрузке.
 *
 * Решение владельца (12.10.2026): система смотрит, кто сколько обращений
 * получил сегодня, и отдаёт новое тому, у кого их меньше. Включается тумблером
 * в настройках — по умолчанию операторы берут обращения сами, потому что от
 * этого зависит их фонд оплаты труда.
 *
 * Здесь только правило выбора: чистая функция, без базы. Нагрузку собирает
 * operators.ts.
 */

/** Нагрузка оператора на момент распределения. */
export interface OperatorLoad {
  userId: number;
  /** Обращений, полученных сегодня (по часовому поясу организации). */
  today: number;
  /** Открытых обращений на нём сейчас. */
  open: number;
  /** Когда ему последний раз досталось обращение; null — ни разу. */
  lastAssignedAt: string | null;
}

const NEVER = Number.NEGATIVE_INFINITY;

function lastAssigned(load: OperatorLoad): number {
  if (!load.lastAssignedAt) return NEVER;
  const time = Date.parse(load.lastAssignedAt);
  return Number.isFinite(time) ? time : NEVER;
}

/**
 * Порядок: меньше обращений сегодня → меньше открытых (незакрытый хвост — тоже
 * нагрузка) → дольше всех без нового обращения → меньший id, чтобы выбор не
 * зависел от порядка строк из базы.
 */
function compareLoad(a: OperatorLoad, b: OperatorLoad): number {
  if (a.today !== b.today) return a.today - b.today;
  if (a.open !== b.open) return a.open - b.open;
  const ta = lastAssigned(a);
  const tb = lastAssigned(b);
  if (ta !== tb) return ta < tb ? -1 : 1;
  return a.userId - b.userId;
}

/** Кому отдать новое обращение; null — операторов нет, обращение остаётся в очереди. */
export function pickOperator(loads: readonly OperatorLoad[]): number | null {
  const [first] = [...loads].sort(compareLoad);
  return first ? first.userId : null;
}
