import { describe, it, expect } from 'vitest';
import {
  parseMailFilter, messageConds, flagConds, threadHavingSql, messageWhereSql,
  isEmptyFilter, EMPTY_FILTER, parseListCursor, type MailQueryFilter,
} from '../src/email/mail-query-filter.js';

/**
 * Условия почтового фильтра. Параметры приходят из HTTP-запроса — источника
 * недоверенного, поэтому мусор обязан превращаться в «условие не задано», а не
 * попадать в SQL. Отдельно проверяем, что значения всегда идут параметрами:
 * подстановка прямо в текст запроса — это SQL-инъекция.
 *
 * Границы периода — АБСОЛЮТНЫЕ МОМЕНТЫ с зоной, а не даты: «сегодня» у человека
 * в Москве начинается в 21:00 UTC предыдущих суток, и сравнение с полуночью по
 * Гринвичу теряло бы письма первых часов суток.
 */
const f = (p: Partial<MailQueryFilter>): MailQueryFilter => ({ ...EMPTY_FILTER, ...p });

describe('разбор параметров', () => {
  it('читает все условия', () => {
    const q = parseMailFilter({
      from: ' Иванов ', subject: 'счёт',
      after: '2026-07-15T00:00:00+03:00', before: '2026-07-16T00:00:00+03:00',
      unread: '1', attachments: 'true', starred: '1', label: '7',
    });
    expect(q.from).toBe('Иванов');
    expect(q.subject).toBe('счёт');
    expect(q.after).toBe('2026-07-14T21:00:00.000Z');
    expect(q.before).toBe('2026-07-15T21:00:00.000Z');
    expect(q.unreadOnly).toBe(true);
    expect(q.withAttachments).toBe(true);
    expect(q.starredOnly).toBe(true);
    expect(q.labelId).toBe(7);
  });

  it('смещение пояса сохраняется: московская полночь — не полночь по Гринвичу', () => {
    const msk = parseMailFilter({ after: '2026-08-04T00:00:00+03:00' }).after;
    const utc = parseMailFilter({ after: '2026-08-04T00:00:00Z' }).after;
    expect(msk).toBe('2026-08-03T21:00:00.000Z');
    expect(utc).toBe('2026-08-04T00:00:00.000Z');
    expect(msk).not.toBe(utc);
  });

  it('голая дата без зоны условием не становится — иначе граница уехала бы на часовой пояс', () => {
    expect(parseMailFilter({ after: '2026-08-04' }).after).toBeNull();
    expect(parseMailFilter({ before: 'вчера' }).before).toBeNull();
    expect(parseMailFilter({ after: '2026-02-31T00:00:00Z' }).after).toBeNull();
  });

  it('пустой запрос даёт пустой фильтр', () => {
    expect(parseMailFilter({})).toEqual(EMPTY_FILTER);
    expect(isEmptyFilter(parseMailFilter({}))).toBe(true);
  });

  it('нечисловая метка отбрасывается', () => {
    expect(parseMailFilter({ label: 'все' }).labelId).toBeNull();
    expect(parseMailFilter({ label: '-3' }).labelId).toBeNull();
  });

  it('слишком длинная подстрока обрезается', () => {
    expect(parseMailFilter({ from: 'я'.repeat(500) }).from.length).toBe(200);
  });
});

describe('предикаты по письму', () => {
  it('отправитель ищется и по адресу, и по имени', () => {
    const params: unknown[] = [];
    const [cond] = messageConds(params, f({ from: 'ivanov' }));
    expect(cond).toContain('m.from_email ILIKE $1');
    expect(cond).toContain('m.from_name ILIKE $1');
    expect(params).toEqual(['%ivanov%']);
  });

  it('значения уходят параметрами, а не текстом запроса', () => {
    const params: unknown[] = [];
    const conds = messageConds(params, f({ from: "'; DROP TABLE email_messages;--" }));
    expect(conds.join(' ')).not.toContain('DROP');
    expect(params[0]).toContain('DROP');
  });

  it('спецсимволы ILIKE экранируются', () => {
    const params: unknown[] = [];
    messageConds(params, f({ subject: 'скидка 100% _итог' }));
    expect(params[0]).toBe('%скидка 100\\% \\_итог%');
  });

  it('верхняя граница строгая — клиент присылает начало следующих суток', () => {
    const params: unknown[] = [];
    const conds = messageConds(params, f({ before: '2026-08-01T00:00:00Z' }));
    expect(conds[0]).toContain('<');
    expect(conds[0]).not.toContain('<=');
  });

  it('нумерация параметров продолжает уже занятые', () => {
    const params: unknown[] = ['занято'];
    const conds = messageConds(params, f({ from: 'a', subject: 'b' }));
    expect(conds[0]).toContain('$2');
    expect(conds[1]).toContain('$3');
    expect(params.length).toBe(3);
  });
});

describe('предикаты-признаки', () => {
  it('непрочитанное, звезда, вложение и метка', () => {
    const params: unknown[] = [];
    const conds = flagConds(params, f({ unreadOnly: true, starredOnly: true, withAttachments: true, labelId: 5 }));
    expect(conds).toContain('NOT m.is_read');
    expect(conds).toContain('m.is_starred');
    expect(conds.some((c) => c.includes('email_attachments'))).toBe(true);
    expect(conds.some((c) => c.includes('email_message_labels'))).toBe(true);
    expect(params).toEqual([5]);
  });

  it('без признаков предикатов нет', () => {
    expect(flagConds([], EMPTY_FILTER)).toEqual([]);
  });
});

describe('условие выборки веток (HAVING)', () => {
  it('содержимое проверяется по «хотя бы одному письму ветки»', () => {
    const sql = threadHavingSql([], f({ from: 'ivanov' }));
    expect(sql.startsWith('bool_or(')).toBe(true);
  });

  it('признаки проверяются по ветке отдельно от содержимого', () => {
    // «письма от Иванова, где в переписке есть непрочитанное» — это ДВА
    // независимых условия, а не требование, чтобы непрочитанным было именно
    // письмо Иванова.
    const sql = threadHavingSql([], f({ from: 'ivanov', unreadOnly: true }));
    expect(sql).toBe('bool_or((m.from_email ILIKE $1 OR m.from_name ILIKE $1)) AND bool_or(NOT m.is_read)');
  });

  it('пустой фильтр условия не даёт', () => {
    expect(threadHavingSql([], EMPTY_FILTER)).toBe('');
  });
});

describe('условие плоского списка (WHERE)', () => {
  it('все условия применяются к одному письму', () => {
    const sql = messageWhereSql([], f({ from: 'ivanov', unreadOnly: true }));
    expect(sql).not.toContain('bool_or');
    expect(sql).toContain(' AND ');
    expect(sql).toContain('NOT m.is_read');
  });

  it('пустой фильтр условия не даёт', () => {
    expect(messageWhereSql([], EMPTY_FILTER)).toBe('');
  });
});

// Аудит почты 16.10.2026, M11: «Показать ещё». Курсор приходит от клиента —
// мусор превращается в «первая страница», а не в ошибку базы.
describe('курсор страницы списка', () => {
  const ok = { cursorPinned: '1', cursorAt: '2026-10-16T09:30:00.123Z', cursorKey: '<a@x.ru>' };

  it('читает курсор ветки и письма', () => {
    expect(parseListCursor(ok, 'thread')).toEqual({ pinned: true, at: '2026-10-16T09:30:00.123Z', key: '<a@x.ru>' });
    expect(parseListCursor({ ...ok, cursorPinned: '0', cursorKey: '42' }, 'message'))
      .toEqual({ pinned: false, at: '2026-10-16T09:30:00.123Z', key: '42' });
  });

  it('неполный или кривой курсор — первая страница', () => {
    expect(parseListCursor({}, 'thread')).toBeNull();
    expect(parseListCursor({ ...ok, cursorAt: 'вчера' }, 'thread')).toBeNull();
    expect(parseListCursor({ ...ok, cursorPinned: 'yes' }, 'thread')).toBeNull();
    // Курсор прежнего порядка «клиенты первыми» (вкладка открыта до выкладки)
    // означает другое место в списке — с него начинается первая страница.
    const { cursorPinned: _pinned, ...legacy } = ok;
    expect(parseListCursor({ ...legacy, cursorClient: '1' }, 'thread')).toBeNull();
    expect(parseListCursor({ ...ok, cursorKey: 'x'.repeat(601) }, 'thread')).toBeNull();
    expect(parseListCursor({ ...ok, cursorKey: '1; DROP TABLE' }, 'message')).toBeNull();
  });
});
