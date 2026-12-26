import { describe, expect, it } from 'vitest';
import { weekLabel } from './home-kpis';
import { LEGACY_FILTER_LABEL, MIXED_CASE_NOUNS, ORPHAN_GROUP, PAY_LABELS, caseCountLabel, caseNouns, clientDebtHint, compactMoney, filterValueLabel, dueNote, footCountLabel, groupValue, groupsFor, monthOptions, payDueNote, payOptions, titleAddsInfo, toCsv } from './home-view';
import type { HomeRow } from './home-model';

describe('подписи таблицы', () => {
  it('срок: просрочка, сегодня, через N дней', () => {
    expect(dueNote('2026-10-09', '2026-10-12')).toEqual({ text: 'просрочка 3 дн', tone: 'bad' });
    expect(dueNote('2026-10-12', '2026-10-12')).toEqual({ text: 'сегодня', tone: 'warn' });
    expect(dueNote('2026-10-20', '2026-10-12')).toEqual({ text: 'через 8 дн', tone: '' });
  });

  // Жучок №110: у договора 2019 г. в этапе «Завершён» горело «просрочка 2816 дн».
  it('у закрытого договора под сроком — «договор не в работе», а не дни просрочки', () => {
    expect(payDueNote('2019-01-31', '2026-10-17', 'closed')).toEqual({ text: 'договор не в работе', tone: '' });
    expect(payDueNote('2026-10-09', '2026-10-12', 'overdue')).toEqual({ text: 'просрочка 3 дн', tone: 'bad' });
    expect(PAY_LABELS.closed).toBe('сверить с 1С');
    expect(payOptions('deal').map(([value]) => value)).toContain('closed');
    expect(payOptions('invoices').map(([value]) => value)).toContain('closed');
  });

  // Решение владельца 21.10.2026: счета до 2023 года без договора ERP — «сверить с 1С» со своим пояснением.
  it('у счёта до 2023 года без договора ERP — своя подпись, фильтр и группа', () => {
    expect(payDueNote('2020-03-10', '2026-10-21', 'closed', true)).toEqual({ text: 'до 2023 г., без договора ERP', tone: '' });
    expect(payOptions('invoices').map(([value]) => value)).toContain('legacy');
    expect(payOptions('clients').map(([value]) => value)).toContain('legacy');
    expect(payOptions('deal').map(([value]) => value)).not.toContain('legacy');
    expect(filterValueLabel('pay', 'legacy', key => key)).toBe('сверить с 1С: до 2023 г., без договора ERP');
    expect(LEGACY_FILTER_LABEL).toBe('Сверить с 1С: до 2023 г., без договора ERP');
    const legacy = { type: 'invoice', party: null, inv: { onecParty: null }, pay: 'closed', legacy: true } as unknown as HomeRow;
    const closed = { type: 'invoice', party: null, inv: { onecParty: null }, pay: 'closed', legacy: false } as unknown as HomeRow;
    expect(groupValue(legacy, 'pay')).toBe(LEGACY_FILTER_LABEL);
    expect(groupValue(closed, 'pay')).toBe('Сверить с 1С');
    expect(clientDebtHint({ debtOutside: 0, debtClosed: 0, debtLegacy: 50_000 })).toContain('оплачен или списан, знает 1С');
  });

  // Жучок №145: «Гарант» — 7 сделок на 29 200 ₽, а «Ждём» 354 310 ₽.
  it('подсказка к «Ждём» клиента называет, откуда долг больше суммы сделок', () => {
    expect(clientDebtHint({ debtOutside: 0, debtClosed: 0 })).toBeUndefined();
    expect(clientDebtHint({ debtOutside: 325_110, debtClosed: 0 })).toContain('не привязан к договору ERP');
    expect(clientDebtHint({ debtOutside: 0, debtClosed: 4100 })).toContain('договор не в работе');
  });

  // Жучок №144 / GitLab #23: «Сделки 947» → без безликого «записей».
  it('существительное счётчика — по виду записей и активному фильтру', () => {
    const of = (...kinds: string[]) => kinds.map(kind => ({ c: { kind } }));
    expect(caseNouns(of('deal', 'deal'))).toEqual(['сделка', 'сделки', 'сделок']);
    expect(caseNouns(of('contract'))).toEqual(['договор', 'договора', 'договоров']);
    expect(caseNouns(of('deal', 'contract'))).toEqual(MIXED_CASE_NOUNS);
    expect(caseNouns([])).toEqual(MIXED_CASE_NOUNS);
    expect(caseNouns([], 'contract')).toEqual(['договор', 'договора', 'договоров']);
    expect(caseNouns([], 'deal')).toEqual(['сделка', 'сделки', 'сделок']);
    expect(caseCountLabel(of('contract', 'deal'))).toBe('1 договор, 1 сделка');
    expect(caseCountLabel([], 'contract')).toBe('0 договоров');
    expect(caseCountLabel([], 'deal')).toBe('0 сделок');
    expect(caseCountLabel([])).toBe('0 договоров и сделок');
  });

  it('название сделки не повторяет клиента второй строкой', () => {
    expect(titleAddsInfo('ООО «Север»', 'ООО «Север»')).toBe(false);
    expect(titleAddsInfo('Север', 'ООО «Север»')).toBe(false);
    expect(titleAddsInfo('Поставка ИБП', 'ООО «Север»')).toBe(true);
    expect(titleAddsInfo('', 'ООО «Север»')).toBe(false);
  });
});

describe('выгрузка в Excel', () => {
  it('точка с запятой, запятая в дробях, кавычки, BOM для кириллицы', () => {
    const csv = toCsv(['Клиент', 'Сумма'], [['ООО «Север»; филиал', 1234.5], ['Тест "А"', null]]);
    expect(csv.startsWith('﻿')).toBe(true);
    expect(csv.slice(1).split('\r\n')).toEqual(['Клиент;Сумма', '"ООО «Север»; филиал";1234,5', '"Тест ""А""";', '']);
  });
});

describe('неделя в цифрах над счетами', () => {
  it('до воскресенья, месяц словом, с годом; без года — только когда это один сегодняшний день', () => {
    expect(weekLabel('2026-10-12')).toBe('12–18 октября 2026');
    expect(weekLabel('2026-09-29')).toBe('29 сентября – 4 октября 2026');
    expect(weekLabel('2026-12-29')).toBe('29 декабря 2026 – 3 января 2027');
    expect(weekLabel('2026-10-11')).toBe('11 октября');
  });
});

describe('месяцы в панели фильтров', () => {
  it('срок вперёд от текущего месяца, дата сделки назад, год всегда', () => {
    const dates = ['2026-09-03', '2026-10-20', '2026-11-02', '2026-10-01', null, '2027-01-15'];
    expect(monthOptions(dates, '2026-10-12', 1, 4)).toEqual([['m:2026-10', 'Октябрь 2026'], ['m:2026-11', 'Ноябрь 2026'], ['m:2027-01', 'Январь 2027']]);
    expect(monthOptions(dates, '2026-10-12', -1, 3)).toEqual([['m:2026-10', 'Октябрь 2026'], ['m:2026-09', 'Сентябрь 2026']]);
  });
});

import { shortDate } from './home-view';

describe('shortDate — даты в списках', () => {
  it('всегда с полным годом: без года только «сегодня», а в списке это дата', () => {
    expect(shortDate('2026-12-12', '2026-10-12')).toBe('12.12.2026');
    expect(shortDate('2025-05-12T00:00:00Z', '2026-10-12')).toBe('12.05.2025');
    expect(shortDate(null, '2026-10-12')).toBe('—');
  });
});

// Жучок №110: «946 из 946 сделок» рядом с «Показать ещё 200».
describe('счётчик под таблицей', () => {
  const nouns: [string, string, string] = ['сделка', 'сделки', 'сделок'];
  it('говорит, сколько строк на экране, если показаны не все', () => {
    expect(footCountLabel(100, 946, 946, nouns)).toBe('показаны 100 из 946 сделок');
    expect(footCountLabel(946, 946, 946, nouns)).toBe('946 сделок');
  });
  it('с фильтром — найдено и всего', () => {
    expect(footCountLabel(100, 300, 946, nouns)).toBe('показаны 100 из 300 найденных · всего 946 сделок');
    expect(footCountLabel(12, 12, 946, nouns)).toBe('найдено 12 из 946 сделок');
  });
});

// Жучок №222: в «Вид → Группировать» не было группы «Клиента нет в ERP».
describe('группировка «Клиент в ERP»', () => {
  it('есть только у счетов: клиенты во вкладке «Клиенты» все из ERP', () => {
    expect(groupsFor('invoices').map(([key]) => key)).toEqual(['', 'region', 'city', 'mgr', 'pay', 'erp']);
    expect(groupsFor('clients').map(([key]) => key)).not.toContain('erp');
    expect(groupsFor('case').map(([key]) => key)).toEqual(['', 'region', 'city', 'type', 'mgr', 'stage', 'pay']);
  });

  it('счёт клиента, которого нет в ERP, — в своей группе; остальные — по наличию клиента', () => {
    const invoice = (patch: object) => ({ type: 'invoice', party: null, inv: { onecParty: null }, ...patch }) as unknown as HomeRow;
    expect(groupValue(invoice({ inv: { onecParty: { inn: '7700000001', name: 'ООО «Новый»' } } }), 'erp')).toBe(ORPHAN_GROUP);
    expect(groupValue(invoice({ party: { id: 3, title: 'ООО «Север»' } }), 'erp')).toBe('Клиент в ERP');
    expect(groupValue(invoice({}), 'erp')).toBe('Клиент не указан');
  });
});

describe('compactMoney — масштабирование сумм (PROD-DOC-01)', () => {
  const sp = (s: string) => s.replace(/\u00A0/g, ' ');
  it('точно делит рубли на 1, 1e3, 1e6, 1e9, 1e12', () => {
    expect(sp(compactMoney(9_999.5))).toBe('9 999,5 ₽');
    expect(sp(compactMoney(12_000))).toBe('12 тыс ₽');
    expect(sp(compactMoney(7_780_000))).toBe('7,78 млн ₽');
    expect(sp(compactMoney(2_460_000_000))).toBe('2,46 млрд ₽');
    expect(sp(compactMoney(1_500_000_000_000))).toBe('1,5 трлн ₽');
  });
});
