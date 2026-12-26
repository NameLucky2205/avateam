// GitLab #48 (жучок №204): ассистент называл срок на день раньше — модель
// пересказывала ISO в UTC. Теперь рядом со сроком лежит он же в поясе
// пользователя, и именно его модель называет.
import { describe, expect, it, vi } from 'vitest';
import { formatLocalDateTime, localizeDatesForModel, withLocalDates } from '../local-dates.js';
import { chatToolOutput } from '../ai/chat-tool-output.js';
import { actionContextPrompt } from '../ai/action-context.js';

vi.mock('../records.js', () => ({ searchRecordsByFilter: vi.fn() }));
vi.mock('../overdue.js', () => ({ overdueBefore: vi.fn(async () => new Date('2026-10-19T15:00:00.000Z')) }));
vi.mock('../user-timezone.js', () => ({ userTimezone: vi.fn(async () => 'Asia/Yakutsk') }));

const { searchRecordsByFilter } = await import('../records.js');
const { listMyTasks } = await import('../my-tasks.js');

/** #55740: срок 10.09.2026 03:00 по Якутску — в UTC это ещё 09.09. */
const DUE_0300 = '2026-09-09T18:00:00.000Z';
/** Срок «датой» 10.09.2026 — 23:59 по Якутску (record-dates.ts). */
const DUE_DATE_ONLY = '2026-09-10T14:59:00.000Z';

describe('formatLocalDateTime', () => {
  it('срок в UTC «09.09» в Якутске — 10.09.2026', () => {
    expect(formatLocalDateTime(DUE_0300, 'Asia/Yakutsk')).toBe('10.09.2026 03:00');
    expect(formatLocalDateTime(new Date(DUE_DATE_ONLY), 'Asia/Yakutsk')).toBe('10.09.2026 23:59');
  });

  it('другой пояс — другая местная дата того же момента', () => {
    expect(formatLocalDateTime(DUE_0300, 'Europe/Moscow')).toBe('09.09.2026 21:00');
  });

  it('не дата, уже отформатированная русская дата и неизвестный пояс — null, без двойного разбора', () => {
    expect(formatLocalDateTime('не дата', 'Asia/Yakutsk')).toBeNull();
    expect(formatLocalDateTime('10.09.2026 03:00', 'Asia/Yakutsk')).toBeNull();
    expect(formatLocalDateTime(null, 'Asia/Yakutsk')).toBeNull();
    expect(formatLocalDateTime(DUE_0300, 'Mars/Olympus')).toBeNull();
  });
});

describe('withLocalDates', () => {
  it('добавляет …Local рядом со сроками на любой глубине и не меняет исходник', () => {
    const src = { id: 1, dueAt: DUE_0300, data: [{ startAt: DUE_DATE_ONLY, createdAt: DUE_0300 }] };
    const out = withLocalDates(src, 'Asia/Yakutsk');
    expect(out).toEqual({
      id: 1, dueAt: DUE_0300, dueAtLocal: '10.09.2026 03:00',
      data: [{ startAt: DUE_DATE_ONLY, startAtLocal: '10.09.2026 23:59', createdAt: DUE_0300 }],
    });
    expect(src).not.toHaveProperty('dueAtLocal');
  });

  it('пустой срок не превращается в дату; посчитанное не перезаписывается', () => {
    expect(withLocalDates({ dueAt: null }, 'Asia/Yakutsk')).toEqual({ dueAt: null });
    expect(withLocalDates({ dueAt: DUE_0300, dueAtLocal: 'уже' }, 'Asia/Yakutsk')).toEqual({ dueAt: DUE_0300, dueAtLocal: 'уже' });
  });
});

describe('ассистент получает сроки в поясе пользователя', () => {
  it('search_records/get_record/my_tasks — модель получает 10.09.2026 без утечки UTC «2026-09-09» (GitLab #48)', () => {
    const page = { data: [{ id: 55740, title: 'Задача', dueAt: DUE_0300, createdAt: DUE_0300 }], meta: { total: 1 } };
    const text = chatToolOutput('search_records', page, 'Asia/Yakutsk');
    expect(text).not.toContain('2026-09-09');
    expect(text).not.toContain('09.09.2026');
    expect(JSON.parse(text).data[0]).toMatchObject({
      dueAt: '10.09.2026 03:00',
      dueAtLocal: '10.09.2026 03:00',
      createdAt: '10.09.2026 03:00',
    });

    const record = { id: 54288, title: 'Запись', dueAt: new Date(DUE_DATE_ONLY) };
    const recText = chatToolOutput('get_record', record, 'Asia/Yakutsk');
    expect(recText).not.toContain('14:59');
    expect(JSON.parse(recText)).toMatchObject({
      dueAt: '10.09.2026 23:59',
      dueAtLocal: '10.09.2026 23:59',
    });

    // Даже если инструмент отдал dueAt в UTC и устаревший dueAtLocal из другого пояса —
    // chatToolOutput пересчитывает оба поля в пояс пользователя без UTC-утечки.
    const myTasksOut = {
      rule: 'Просроченные',
      total: 1,
      data: [{ id: 55740, title: 'Просроченная', dueAt: DUE_0300, dueAtLocal: '09.09.2026 18:00' }],
    };
    const myTasksText = chatToolOutput('my_tasks', myTasksOut, 'Asia/Yakutsk');
    expect(myTasksText).not.toContain('2026-09-09');
    expect(myTasksText).not.toContain('09.09.2026');
    expect(JSON.parse(myTasksText).data[0]).toMatchObject({
      dueAt: '10.09.2026 03:00',
      dueAtLocal: '10.09.2026 03:00',
    });
    // Исходный объект не мутируется
    expect(myTasksOut.data[0]!.dueAt).toBe(DUE_0300);
    expect(localizeDatesForModel({ dueAt: '10.09.2026 03:00' }, 'Asia/Yakutsk')).toEqual({ dueAt: '10.09.2026 03:00' });
  });

  it('actionContextPrompt предупреждает модель не сдвигать даты из ответов инструментов', () => {
    const prompt = actionContextPrompt({ now: new Date('2026-10-20T01:00:00Z'), timeZone: 'Asia/Yakutsk', userId: 5 });
    expect(prompt).toContain('Asia/Yakutsk');
    expect(prompt).toContain('не сдвигая');
  });

  it('без пояса — как раньше, ничего не добавляется', () => {
    expect(JSON.parse(chatToolOutput('get_record', { dueAt: DUE_0300 }))).toEqual({ dueAt: DUE_0300 });
  });

  it('my_tasks отдаёт dueAtLocal в поясе пользователя', async () => {
    vi.mocked(searchRecordsByFilter).mockResolvedValue({
      data: [{ id: 55740, title: 'Просроченная', statusName: 'В работе', dueAt: DUE_0300, projectName: null }],
      meta: { total: 1 },
    } as never);
    const res = await listMyTasks({ userId: 5, role: 'member', isStaff: true }, { due: 'overdue', limit: 10 });
    expect(res.data[0]).toMatchObject({ id: 55740, dueAt: DUE_0300, dueAtLocal: '10.09.2026 03:00' });
  });
});
