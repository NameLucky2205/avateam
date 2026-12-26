import { describe, expect, it } from 'vitest';
import type { PayrollTypeInfo } from '../integrations/onec-payroll-types.js';
import { classifyType } from './bonus-rules.js';

const type = (title: string, extra: Partial<PayrollTypeInfo> = {}): PayrollTypeInfo => ({
  title, archived: false, predefined: '', category: 'Прочее', operation: 'НачисленоДоход', incomeCategory: '', incomeCode: null, ...extra,
});

describe('Признаки премии в 1С', () => {
  it.each(['Премия', 'Ежемесячная премия', '  ПРЕМИЯ за выполнение плана', 'Премирование сотрудников',
    'Премия KPI', 'Премия 10%', 'Премия единовременная', 'Премия ежеквартальная',
    'Премии по итогам года', 'Премия за выполнение плана и качество работы', 'Премия квартальная'])('определяет премию по названию %s', title => {
    expect(classifyType(type(title))).toMatchObject({ classification: 'bonus', origin: 'automatic', title, manual: null });
  });
  it('учитывает предопределённый вид и однозначный код дохода', () => {
    expect(classifyType(type('KPI', { predefined: 'ПремияЗаРезультатыРаботы' })).classification).toBe('bonus');
    expect(classifyType(type('KPI', { incomeCode: '2002' }))).toMatchObject({ classification: 'bonus', incomeCode: '2002' });
    expect(classifyType(type('Премия', { incomeCode: '2003' })).classification).toBe('bonus');
  });
  it.each(['Оклад с премией', 'Резерв премий', 'Районный коэффициент на премию', 'Компенсация премии',
    'Не премия', 'Премия и оклад', 'Премия за месяц плюс надбавка', 'Премиальная надбавка',
    'Премия за месяц + материальная помощь', 'Премия и матпомощь', 'Премия за месяц + KPI', 'Премия и KPI',
    'Оплата по окладу и KPI', 'Оклад + KPI', 'Доплата за ночные часы'])('не угадывает по слову в %s', title => {
    expect(classifyType(type(title, { incomeCode: '2002' })).classification).toBeNull();
  });
  it.each(['Оплата по окладу', 'Оплата по окладу АУП1', 'Оплата по окладу ПР ИБ', 'Договор оказания услуг',
    'Доплата до уровня МРОТ', 'Доплата за совмещение должностей', 'Материальная помощь', 'Компенсация отпуска',
    'Компенсация отпуска при увольнении', 'Пособие по уходу за ребенком до 1,5 лет', 'Северная надбавка',
    'Оплата по среднему заработку при нахождении работника в командировке', 'Районный коэффициент'])('отделяет %s', title => {
    expect(classifyType(type(title))).toMatchObject({ classification: 'other', origin: 'automatic' });
  });
  it('сохраняет неопределённость при противоречии, недоступном виде и неоднозначном коде', () => {
    for (const info of [undefined, type('Премия', { category: 'РайонныйКоэффициент' }),
      type('Отпуск', { incomeCode: '2002' }), type('Иное', { incomeCode: '2003' }),
      type('Вознаграждение', { incomeCode: '2000' }), type('Оплата по окладу и KPI')]) {
      expect(classifyType(info)).toMatchObject({ classification: null, origin: 'unknown', manual: null });
    }
  });
  it('отметка владельца имеет приоритет и при недоступном справочнике', () => {
    expect(classifyType(undefined, 'bonus')).toMatchObject({ classification: 'bonus', origin: 'manual', manual: 'bonus' });
    expect(classifyType(type('Премия'), 'other')).toMatchObject({ classification: 'other', origin: 'manual', manual: 'other' });
  });
});
