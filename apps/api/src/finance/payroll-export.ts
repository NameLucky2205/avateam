import { buildXlsx, type ExportSheet } from '../dev/xlsx-writer.js';
import type { Decision } from './bonus-rules.js';
import type { PayrollReconciliation } from './payroll-reconciliation.js';

type Amount = number | null;
interface PayrollAmounts {
  salary: Amount;
  allowances: Amount;
  bonus: Amount;
  compensation: Amount;
  other: Amount;
  accrued: Amount;
  incomeTax: Amount;
  withheld: Amount;
  net: Amount;
  paid: Amount;
  contributions: Amount;
  cost: Amount;
  previous: Amount;
  delta: Amount;
  previousBonus: Amount;
  previousCost: Amount;
}

interface PayrollExport {
  source: 'accounting';
  from: string;
  month: string;
  previousFrom: string;
  previousMonth: string;
  asOf: string;
  documents: { payroll: number; bonus: number };
  bankPaid: Amount;
  reconciliation?: PayrollReconciliation | null;
  totals: PayrollAmounts & { documentBonus: Amount };
  rows: (PayrollAmounts & { employee: string })[];
  trend: (Pick<PayrollAmounts, 'accrued' | 'bonus' | 'cost'> & { month: string })[];
  types: (Pick<Decision, 'title' | 'classification'> & { kind: 'payroll' | 'contract'; amount: number; lines: number })[];
  warnings: string[];
}

const period = (from: string, to: string) => from === to ? from : `${from} – ${to}`;

const directPayment = (amount: Amount) => amount ?? '—';

function bankSummary(report: PayrollExport): ExportSheet['rows'] {
  const data = report.reconciliation;
  if (!data) return [
    ['Списано банком на зарплату, ₽', report.bankPaid, 'Все зарплатные списания, включая общие реестры. Общие и прямые выплаты учтены по дате списания.'],
    ['Сверка выплат', 'Общие реестры не распределены по сотрудникам. По разнице между расчётом и прямыми выплатами нельзя определить долг.'],
  ];
  return [
    ['Списано банком на зарплату, ₽', data.bankTotal, 'По дате списания. Возможна выплата за предыдущие месяцы.'],
    ['Последний день сверки', data.through, 'На листе «Сверка» карточки одного физлица объединены.'],
    ['Распределено по физлицам, ₽', data.matched, 'По банковским списаниям и проводкам Дт 70 Кт 51.'],
    ['В том числе напрямую, ₽', data.direct, 'Прямые выплаты по карточкам отдельно не прибавляйте.'],
    ['В том числе по ведомостям, ₽', data.byStatement, 'По ссылкам на ведомости в списаниях и проводкам по физлицам.'],
    ['Осталось распределить, ₽', data.unallocated, 'Входит в сумму списаний банка.'],
    ['Всего списаний', data.bankTotal === null ? null : data.documents],
    ['Сверено списаний', data.matched === null ? null : data.matchedDocuments],
    ['Из них общих списаний', data.matched === null ? null : data.statementDocuments],
    ['Ведомостей в общих списаниях', data.matched === null ? null : data.statements, 'Одно списание может объединять несколько ведомостей.'],
    ['К выплате сотрудникам на дату сверки, ₽', data.employerOwes, 'Кредитовые остатки счёта 70. Срок выплаты может ещё не наступить.'],
    ['Дебетовые остатки на дату сверки, ₽', data.employeeOwes, 'По счёту 70, в том числе возможны авансы.'],
    ['Знак остатка в «Сверке»', 'Плюс означает кредит, минус — дебет.', 'Остаток на начало плюс кредит минус дебет даёт остаток на конец.'],
    ['Детализация выплат', 'Лист «Выплаты»', 'Номер физлица соответствует листу «Сверка» и действует только в этом файле.'],
  ];
}

function reconciliationSheets(data: PayrollReconciliation): ExportSheet[] {
  return [
    {
      name: 'Сверка',
      headers: [
        '№ физлица', 'Физическое лицо', 'После удержаний по расчёту, ₽', 'Напрямую, ₽', 'По ведомостям, ₽',
        'Всего сверено по банку, ₽', 'Остаток на начало, ₽', 'Кредит счёта 70, ₽', 'Дебет счёта 70, ₽',
        'Остаток на ' + data.through + ', ₽',
      ],
      rows: data.rows.map((row, i) => [
        i + 1, row.employee, row.net, row.direct, row.byStatement, row.paid, row.opening, row.credit, row.debit, row.closing,
      ]),
    },
    {
      name: 'Выплаты',
      headers: ['№ физлица', 'Физическое лицо', 'Дата списания', 'Вид выплаты', 'Выплата физлицу, ₽', 'Ведомостей в списании'],
      rows: data.rows.flatMap((row, i) => row.payments.map(payment => [
        i + 1, row.employee, payment.date, payment.kind === 'statement' ? 'По ведомости' : 'Прямой перевод',
        payment.amount, payment.statements,
      ])),
    },
  ];
}

export function payrollXlsx(report: PayrollExport): Buffer {
  const { totals } = report;
  const current = period(report.from, report.month);
  const previous = period(report.previousFrom, report.previousMonth);

  // Берём проверенные итоги из отчёта. Сумма видимых строк может быть неполной.
  function employees(name: string, columns: [keyof PayrollAmounts, string][]): ExportSheet {
    const values = (row: PayrollAmounts) => columns.map(([field]) =>
      field === 'paid' ? directPayment(row.paid) : row[field]);
    return {
      name,
      headers: ['Сотрудник', ...columns.map(([, title]) => title)],
      rows: [
        ...report.rows.map(row => [row.employee, ...values(row)]),
        ['Итого', ...values(totals)],
      ],
    };
  }

  return buildXlsx([
    {
      name: 'Сводка',
      headers: ['Показатель', 'Значение', 'Пояснение'],
      rows: [
        ['Период начисления', current, 'Все суммы в рублях. Пустая ячейка означает, что сумма неизвестна.'],
        ['Период сравнения', previous, 'Предыдущий период такой же длительности.'],
        ['Источник', '1С:Бухгалтерия', 'Проведённые документы. Авансовые расчёты исключены.'],
        ['Отчёт сформирован', report.asOf],
        ['Расчётов зарплаты', report.documents.payroll],
        ['Документов о премиях', report.documents.bonus],
        ['Начислено, ₽', totals.accrued],
        ['Из них премии, ₽', totals.bonus, 'Премии в составе зарплаты и по отдельным документам.'],
        ['По документам о премиях, ₽', totals.documentBonus, 'Для сверки. Отдельно к премиям не прибавляется.'],
        ['К выплате по расчёту, ₽', totals.net, 'Начислено за вычетом исчисленного НДФЛ и прочих удержаний, до вычета авансов.'],
        ['Прямые выплаты по карточкам сотрудников, ₽', directPayment(totals.paid), 'На листе «Сотрудники» учтены только однозначные переводы. Прочерк означает, что связь не подтверждена.'],
        ...bankSummary(report),
        ['Расходы работодателя, ₽', totals.cost, 'Начислено плюс страховые взносы работодателя.'],
        ...report.warnings.map(message => ['Предупреждение', message]),
      ],
    },
    employees('Сотрудники', [
      ['salary', 'Оклад, ₽'],
      ['allowances', 'Доплаты, надбавки и районный коэффициент, ₽'],
      ['bonus', 'Премии, ₽'],
      ['compensation', 'Компенсации, ₽'],
      ['other', 'Прочие, включая договоры, ₽'],
      ['accrued', 'Начислено, ₽'],
      ['incomeTax', 'Исчисленный НДФЛ, ₽'],
      ['withheld', 'Прочие удержания, ₽'],
      ['net', 'К выплате по расчёту до вычета авансов, ₽'],
      ['paid', 'Прямые выплаты, ₽'],
      ['contributions', 'Страховые взносы, ₽'],
      ['cost', 'Расходы работодателя, ₽'],
    ]),
    employees('Сравнение', [
      ['accrued', `Начислено, ₽ · ${current}`],
      ['previous', `Начислено, ₽ · ${previous}`],
      ['delta', 'Изменение начислений, ₽'],
      ['bonus', `Премии, ₽ · ${current}`],
      ['previousBonus', `Премии, ₽ · ${previous}`],
      ['cost', `Расходы работодателя, ₽ · ${current}`],
      ['previousCost', `Расходы работодателя, ₽ · ${previous}`],
    ]),
    {
      name: 'По месяцам',
      headers: ['Месяц', 'Начислено, ₽', 'Премии, ₽', 'Расходы работодателя, ₽'],
      rows: report.trend.map(row => [row.month, row.accrued, row.bonus, row.cost]),
    },
    {
      name: 'Виды начислений',
      headers: ['Вид начисления в зарплате', 'Строк', 'Сумма, ₽', 'Премия'],
      rows: report.types.map(type => [
        type.kind === 'contract' ? 'По договорам' : type.title || 'Название недоступно',
        type.lines, type.amount, type.classification === null ? 'Требует сверки' : type.classification === 'bonus',
      ]),
    },
    ...(report.reconciliation ? reconciliationSheets(report.reconciliation) : []),
  ]);
}
