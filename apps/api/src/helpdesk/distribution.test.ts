import { describe, expect, it } from 'vitest';
import { pickOperator, type OperatorLoad } from './distribution.js';

const load = (userId: number, today: number, open = 0, lastAssignedAt: string | null = null): OperatorLoad =>
  ({ userId, today, open, lastAssignedAt });

describe('pickOperator — кому отдать новое обращение', () => {
  it('операторов нет — некому: обращение остаётся в очереди', () => {
    expect(pickOperator([])).toBeNull();
  });

  it('получает тот, у кого сегодня меньше всего обращений', () => {
    expect(pickOperator([load(1, 5), load(2, 2), load(3, 4)])).toBe(2);
  });

  it('поровну за сегодня — тот, у кого меньше открытых: незакрытый хвост тоже нагрузка', () => {
    expect(pickOperator([load(1, 3, 7), load(2, 3, 1), load(3, 3, 4)])).toBe(2);
  });

  it('и тут поровну — тот, кто дольше всех без нового обращения; ни разу не получавший — первым', () => {
    expect(pickOperator([
      load(1, 0, 0, '2026-10-12T09:00:00Z'),
      load(2, 0, 0, '2026-10-12T08:00:00Z'),
    ])).toBe(2);
    expect(pickOperator([load(1, 0, 0, '2026-10-12T08:00:00Z'), load(2, 0, 0, null)])).toBe(2);
  });

  it('совсем поровну — меньший id: выбор не зависит от порядка строк из базы', () => {
    expect(pickOperator([load(9, 1, 1), load(4, 1, 1), load(7, 1, 1)])).toBe(4);
    expect(pickOperator([load(4, 1, 1), load(9, 1, 1)])).toBe(4);
  });

  it('входной список не меняется', () => {
    const loads = [load(3, 2), load(1, 1)];
    const copy = JSON.parse(JSON.stringify(loads));
    pickOperator(loads);
    expect(loads).toEqual(copy);
  });
});
