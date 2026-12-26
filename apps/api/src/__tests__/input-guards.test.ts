// Защита от мусора на входе: идентификаторы, даты, названия.
//
// Три отчёта аудита (TASK-198, 199, 201) об одном и том же: неверные данные
// доезжали до SQL, и человек получал 500 с текстом драйвера PostgreSQL. Наружу
// не должно попадать устройство базы, а ошибка должна называть, что не так.
import { describe, it, expect } from 'vitest';
import { recordCreateSchema, recordUpdateSchema } from '@avateam/shared';

/** Копия правила из server.ts: что считается идентификатором в адресе. */
const ID_RE = /^[1-9][0-9]{0,14}$/;

describe('идентификатор в адресе', () => {
  it('принимает обычные номера записей', () => {
    for (const v of ['1', '58490', '999999999']) expect(ID_RE.test(v)).toBe(true);
  });

  it('отвергает буквы — именно они давали 500', () => {
    for (const v of ['abc', 'x', '12abc', 'abc12']) expect(ID_RE.test(v)).toBe(false);
  });

  it('отвергает дробное и отрицательное', () => {
    for (const v of ['58488.5', '-1', '1.0']) expect(ID_RE.test(v)).toBe(false);
  });

  it('отвергает ноль и пустое', () => {
    for (const v of ['0', '', ' ']) expect(ID_RE.test(v)).toBe(false);
  });

  it('отвергает число длиннее любого настоящего id', () => {
    expect(ID_RE.test('99999999999999999999')).toBe(false);
  });
});

describe('дата срока и начала', () => {
  const base = { objectTypeKey: 'task', title: 'Задача' };

  it('принимает нормальную дату', () => {
    const r = recordCreateSchema.safeParse({ ...base, dueAt: '2026-09-30T18:00:00Z' });
    expect(r.success).toBe(true);
  });

  it('принимает отсутствие даты', () => {
    expect(recordCreateSchema.safeParse(base).success).toBe(true);
    expect(recordCreateSchema.safeParse({ ...base, dueAt: null }).success).toBe(true);
  });

  it('отвергает мусор вместо даты', () => {
    const r = recordCreateSchema.safeParse({ ...base, dueAt: 'not-a-date' });
    expect(r.success).toBe(false);
  });

  it('так же строго при правке записи', () => {
    expect(recordUpdateSchema.safeParse({ dueAt: 'garbage' }).success).toBe(false);
    expect(recordUpdateSchema.safeParse({ startAt: 'вчера' }).success).toBe(false);
    expect(recordUpdateSchema.safeParse({ dueAt: '2026-01-01' }).success).toBe(true);
  });
});

describe('название записи', () => {
  it('пустое название больше не создаёт «(без названия)»', () => {
    expect(recordCreateSchema.safeParse({ objectTypeKey: 'contract', title: '' }).success).toBe(false);
    expect(recordCreateSchema.safeParse({ objectTypeKey: 'contract', title: '   ' }).success).toBe(false);
  });

  it('название обязательно, а не подставляется по умолчанию', () => {
    expect(recordCreateSchema.safeParse({ objectTypeKey: 'contract' }).success).toBe(false);
  });

  it('обрезает пробелы по краям', () => {
    const r = recordCreateSchema.safeParse({ objectTypeKey: 'task', title: '  Договор  ' });
    expect(r.success && r.data.title).toBe('Договор');
  });

  it('при правке пустым названием запись не обезличить', () => {
    expect(recordUpdateSchema.safeParse({ title: '' }).success).toBe(false);
    expect(recordUpdateSchema.safeParse({ title: 'Новое' }).success).toBe(true);
  });
});
