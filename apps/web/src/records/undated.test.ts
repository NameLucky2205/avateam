import { describe, expect, it } from 'vitest';
import type { RecordFull, StatusRow } from '../api';
import { undatedBadge } from './undated';

const statuses = [
  { key: 'new', active: true },
  { key: 'lost', active: false },
] as unknown as StatusRow[];

function deal(id: number, statusKey: string, dueAt: string | null): RecordFull {
  return { id, statusKey, dueAt, data: {} } as unknown as RecordFull;
}

describe('«N без даты» в календаре сходится со списком (жучок №174, п. 2)', () => {
  it('завершённые без даты названы отдельно: список «Активные» их не показывает', () => {
    // 70 в календаре против 69 в выгрузке «Активных»: лишняя — закрытая
    // «Неуспешно» сделка без срока (#60735).
    const rows = [deal(1, 'new', null), deal(2, 'new', null), deal(3, 'lost', null), deal(4, 'new', '2026-10-20T09:00:00Z')];
    expect(undatedBadge(rows, statuses)).toEqual({
      text: '3 без даты · активных 2',
      title: 'Записей без даты: 3, из них активных 2. Список «Активные» и его выгрузка считают только активные; календарь — все.',
    });
  });

  it('все без даты активны — одна цифра', () => {
    expect(undatedBadge([deal(1, 'new', null)], statuses)).toEqual({
      text: '1 без даты',
      title: 'Записей без даты: 1, все активные.',
    });
  });

  it('без даты нет — значка нет', () => {
    expect(undatedBadge([deal(4, 'new', '2026-10-20T09:00:00Z')], statuses)).toBeNull();
  });

  it('невалидная дата считается отсутствующей, как на сетке', () => {
    expect(undatedBadge([deal(5, 'new', 'не дата')], statuses)?.text).toBe('1 без даты');
  });
});
