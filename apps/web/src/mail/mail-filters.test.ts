import { describe, it, expect } from 'vitest';
import {
  emptyConditions, resolvePeriod, periodBounds, conditionsToParams, countConditions, describeConditions,
  quickFilterParams,
} from './mail-filters';
import type { MailFilterConditions } from '../api';

/**
 * Условия почтового фильтра. Главное — период: он считается по местному времени
 * человека («сегодня» — его сегодня), а границы обязаны включать крайние дни,
 * иначе письмо, пришедшее сегодня утром, в отбор «за неделю» не попадёт.
 */
const c = (patch: Partial<MailFilterConditions> = {}): MailFilterConditions => ({
  ...emptyConditions(), ...patch,
});

// 15 июля 2026, 13:40 по местному времени.
const NOW = new Date(2026, 6, 15, 13, 40);

const folderLabel = (k: string): string =>
  ({ inbox: 'Входящие', sent: 'Отправленные', archive: 'Архив' } as Record<string, string>)[k] ?? k;
const accountLabel = (a: unknown): string => (a === 'unassigned' ? 'без ящика' : `ящик ${String(a)}`);

describe('период отбора', () => {
  it('«сегодня» — один текущий день', () => {
    expect(resolvePeriod(c({ period: 'today' }), NOW)).toEqual({ dateFrom: '2026-07-15', dateTo: '2026-07-15' });
  });

  it('«за неделю» включает сегодня и ещё шесть дней', () => {
    expect(resolvePeriod(c({ period: 'week' }), NOW)).toEqual({ dateFrom: '2026-07-09', dateTo: '2026-07-15' });
  });

  it('«за месяц» и «за год» отсчитываются от сегодня', () => {
    expect(resolvePeriod(c({ period: 'month' }), NOW).dateFrom).toBe('2026-06-16');
    expect(resolvePeriod(c({ period: 'year' }), NOW).dateFrom).toBe('2025-07-16');
  });

  it('переход через границу месяца считается верно', () => {
    expect(resolvePeriod(c({ period: 'week' }), new Date(2026, 2, 3, 10, 0)).dateFrom).toBe('2026-02-25');
  });

  it('«за всё время» границ не ставит', () => {
    expect(resolvePeriod(c(), NOW)).toEqual({ dateFrom: null, dateTo: null });
  });

  it('свой период берётся как есть, включая незаполненный край', () => {
    expect(resolvePeriod(c({ period: 'range', dateFrom: '2025-01-01', dateTo: null }), NOW))
      .toEqual({ dateFrom: '2025-01-01', dateTo: null });
  });

  it('период считается по местному времени, а не по UTC', () => {
    // 23:30 по местному времени 15-го: в UTC это уже 16-е, но «сегодня» — 15-е.
    expect(resolvePeriod(c({ period: 'today' }), new Date(2026, 6, 15, 23, 30)).dateFrom).toBe('2026-07-15');
  });
});

describe('параметры запроса', () => {
  it('границы уходят абсолютными моментами, а не голыми датами', () => {
    // Сервер хранит время писем с зоной: голая дата означала бы полночь по
    // Гринвичу, и письмо, пришедшее в Москве в 01:20, выпало бы из «сегодня».
    const b = periodBounds(c({ period: 'today' }), NOW);
    expect(b.after).toBe(new Date(2026, 6, 15, 0, 0, 0, 0).toISOString());
    expect(b.before).toBe(new Date(2026, 6, 16, 0, 0, 0, 0).toISOString());
    expect(b.after).toMatch(/T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });

  it('последний день периода входит целиком', () => {
    // Верхняя граница — начало следующих суток, сервер сравнивает строго меньше.
    const b = periodBounds(c({ period: 'range', dateFrom: '2026-07-01', dateTo: '2026-07-31' }), NOW);
    expect(b.before).toBe(new Date(2026, 7, 1, 0, 0, 0, 0).toISOString());
  });

  it('пустые условия параметров не дают', () => {
    expect(conditionsToParams(c(), null, NOW)).toEqual({});
  });

  it('передаёт все заданные условия', () => {
    const p = conditionsToParams(
      c({ from: 'Иванов', subject: 'счёт', unreadOnly: true, withAttachments: true, starredOnly: true, period: 'today' }),
      7, NOW,
    );
    expect(p).toEqual({
      from: 'Иванов', subject: 'счёт', unread: '1', attachments: '1', starred: '1',
      label: '7',
      after: new Date(2026, 6, 15, 0, 0, 0, 0).toISOString(),
      before: new Date(2026, 6, 16, 0, 0, 0, 0).toISOString(),
    });
  });

  it('метка передаётся номером, а имя в запрос не уходит', () => {
    const p = conditionsToParams(c({ labelName: 'Бухгалтерия' }), 3, NOW);
    expect(p.label).toBe('3');
    expect(p.labelName).toBeUndefined();
  });

  it('метка без найденного номера условием не становится', () => {
    expect(conditionsToParams(c({ labelName: 'Удалённая' }), null, NOW).label).toBeUndefined();
  });
});

describe('счётчик условий', () => {
  it('пустой фильтр — ноль, папка не считается', () => {
    expect(countConditions(c({ folder: 'archive' }))).toBe(0);
  });

  it('считает каждое заданное условие', () => {
    expect(countConditions(c({ from: 'a', unreadOnly: true, period: 'week' }))).toBe(3);
  });
});

describe('описание условий', () => {
  it('перечисляет условия по-русски', () => {
    const text = describeConditions(
      c({ folder: 'inbox', from: 'Иванов', subject: 'акт', unreadOnly: true, period: 'week' }),
      folderLabel as never, accountLabel as never,
    );
    expect(text).toContain('Входящие');
    expect(text).toContain('от «Иванов»');
    expect(text).toContain('тема «акт»');
    expect(text).toContain('непрочитанные');
    expect(text).toContain('за неделю');
  });

  it('свой период показывает обе границы, а при одной — только её', () => {
    const both = describeConditions(c({ period: 'range', dateFrom: '2026-01-01', dateTo: '2026-03-01' }), folderLabel as never, accountLabel as never);
    expect(both).toContain('с 2026-01-01 по 2026-03-01');
    const one = describeConditions(c({ period: 'range', dateFrom: '2026-01-01' }), folderLabel as never, accountLabel as never);
    expect(one).toContain('с 2026-01-01');
    expect(one).not.toContain('по ');
  });

  it('пустой фильтр описывается одной папкой', () => {
    expect(describeConditions(c(), folderLabel as never, accountLabel as never)).toBe('Входящие');
  });
});

describe('быстрые фильтры-чипы → параметры запроса', () => {
  // Регресс: чипы отбирали в браузере по уже загруженной сотне переписок.
  // Папка с непрочитанными за её пределами показывала пустоту при счётчике 15.
  const f = (patch: Partial<Parameters<typeof quickFilterParams>[0]> = {}) => ({
    unreadOnly: false, realOnly: false, withAttachments: false, starredOnly: false, ...patch,
  });

  it('ничего не выбрано — параметров нет', () => {
    expect(quickFilterParams(f(), null)).toEqual({});
  });

  it('«Непрочитанные» уходит на сервер параметром unread', () => {
    expect(quickFilterParams(f({ unreadOnly: true }), null)).toEqual({ unread: '1' });
  });

  it('имена параметров совпадают с сохранёнными фильтрами (их разбирает один parseMailFilter)', () => {
    const quick = quickFilterParams(
      f({ unreadOnly: true, withAttachments: true, starredOnly: true }), 7,
    );
    const saved = conditionsToParams(
      c({ unreadOnly: true, withAttachments: true, starredOnly: true }), 7, NOW,
    );
    expect(Object.keys(quick).sort()).toEqual(Object.keys(saved).sort());
    expect(quick).toEqual(saved);
  });

  it('метка уходит номером', () => {
    expect(quickFilterParams(f(), 42)).toEqual({ label: '42' });
  });
});
