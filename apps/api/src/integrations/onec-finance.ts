import { z } from 'zod';
import type { OnecDocumentSource } from './onec.js';
import { payrollEntities } from './onec-payroll-entities.js';
import { controlEntities } from './onec-control-entities.js';

// Для выписки не нужны ни основания, ни расшифровки из отчёта сверки.
const bankFields = 'Ref_Key,Number,Date,Posted,DeletionMark,ВидОперации,СуммаДокумента,ВалютаДокумента_Key,'
  + 'НазначениеПлатежа,Контрагент,Контрагент_Type';

// Состав доступных наборов и полей задаёт сервер. Маршруты не принимают
// ни имя сущности, ни произвольный OData-фильтр из интерфейса.
const sources = {
  ...controlEntities,
  payroll: { ...payrollEntities.payroll, source: 'accounting' },
  bonus: { ...payrollEntities.bonus, source: 'accounting' },
  salaryPayments: { ...controlEntities.bpOutcome,
    fields: 'Ref_Key,Date,Posted,DeletionMark,ВидОперации,СуммаДокумента,ВалютаДокумента_Key,Организация_Key,Контрагент,Контрагент_Type,'
      + 'ПеречислениеЗаработнойПлаты/LineNumber,ПеречислениеЗаработнойПлаты/СуммаПлатежа,'
      + 'ПеречислениеЗаработнойПлаты/Ведомость,ПеречислениеЗаработнойПлаты/Ведомость_Type' },
  bankIncome: { ...controlEntities.bpIncome, fields: bankFields },
  bankOutcome: { ...controlEntities.bpOutcome, fields: bankFields },
} as const;
export type FinanceKind = keyof typeof sources;
export const financeEntityNames = Object.values(sources).map(item => item.entity);
const day = z.string().date();

const validMonth = /^(20\d\d|2100)-(0[1-9]|1[0-2])$/;
export function financeMonthQuery(base: URL, kind: FinanceKind, month: string, from = month) {
  if (!Object.hasOwn(sources, kind)) throw new Error('Unsupported 1C entity');
  const { source, entity, fields, dateField } = sources[kind];
  const application = source === 'unf' ? '/a/sbm/' : '/a/ea/';
  if (!base.pathname.startsWith(application) || !validMonth.test(month) || !validMonth.test(from)
      || from > month || (from !== month && !['payroll', 'bonus', 'salaryPayments'].includes(kind))) {
    throw new Error('Invalid 1C accounting query');
  }
  // Дату документа, месяц начисления и период регистрации сравниваем
  // с границами календарного месяца 1С без смещения по часовому поясу ERP.
  const start = from + '-01T00:00:00';
  const end = new Date(month + '-01T00:00:00Z');
  end.setUTCMonth(end.getUTCMonth() + 1);
  const filter = 'DeletionMark eq false and Posted eq true'
    + ` and ${dateField} ge datetime'${start}' and ${dateField} lt datetime'${end.toISOString().slice(0, 19)}'`
    + (kind === 'salaryPayments'
      ? " and (ВидОперации eq 'ПеречислениеЗП' or ВидОперации eq 'ПеречислениеЗаработнойПлатыРаботнику')" : '');
  function verify(rows: OnecDocumentSource[]) {
    for (const row of rows) {
      const date = row[dateField];
      if (row.Posted !== true || typeof date !== 'string' || date.slice(0, 7) < from || date.slice(0, 7) > month
        || !day.safeParse(date.slice(0, 10)).success) throw new Error('Invalid 1C finance document period');
    }
    return rows;
  }
  return { entity, fields, filter, verify };
}
