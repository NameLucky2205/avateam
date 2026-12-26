import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { OnecReader } from '../integrations/onec.js';
import type { PayrollTypeInfo } from '../integrations/onec-payroll-types.js';
import { classifyType, contractDecision, type Classification, type Decision } from './bonus-rules.js';

import { cents, checked, component, documentCharges, rubles } from './payroll-detail.js';
import { addCharges, addEmployee, employeeRow, figures, periods, summarise, type Employee } from './payroll-period.js';
import { payrollBank } from './payroll-bank.js';
import { confirmedCards, netByPerson, reconcilePayroll, throughDay, type PayrollReconciliation } from './payroll-reconciliation.js';

type Labels = ReadonlyMap<string, Classification>;
type Note = Decision & { code: string; exampleMonth: string; kind: 'payroll' | 'contract'; lines: number; amount: number };

const guid = z.guid().transform(value => value.toLowerCase());
const ref = guid.refine(value => value !== '00000000-0000-0000-0000-000000000000');
const line = z.object({
  LineNumber: z.union([z.string().regex(/^\d+$/), z.number()]).transform(Number).pipe(z.number().int().safe().positive()),
  Сотрудник_Key: ref, Результат: z.number().finite(),
});
const header = z.object({
  Организация_Key: ref.optional(),
  Удержано: z.unknown().optional(), Удержания: z.unknown().optional(), НДФЛ: z.unknown().optional(), Взносы: z.unknown().optional(),
  Ref_Key: ref, Posted: z.literal(true), DeletionMark: z.literal(false), Начислено: z.number().finite(),
});
const payroll = header.extend({
  МесяцНачисления: z.string(), ПерваяПоловинаМесяца: z.boolean(),
  Начисления: z.array(line.extend({ Начисление_Key: ref })),
  НачисленияПоДоговорам: z.array(line),
});
const bonus = header.extend({
  ПериодРегистрации: z.string(), ВидПремии_Key: guid, Начисления: z.array(line),
});

function sumLines(lines: z.infer<typeof line>[]): number {
  if (new Set(lines.map(l => l.LineNumber)).size !== lines.length) throw new Error('Duplicate 1C payroll line');
  return lines.reduce((sum, item) => checked(sum + cents(item.Результат)), 0);
}

const hash = (source: string, key: string) => createHash('sha256').update(`${source}|${key}`).digest('hex');

async function readPeriod(reader: OnecReader, months: string[]) {
  const end = months[months.length - 1]!;
  const [salaryDocs, bonusDocs] = await Promise.all([
    reader.financeDocuments('payroll', end, months[0]), reader.financeDocuments('bonus', end, months[0]),
  ]);
  const salaries: z.infer<typeof payroll>[] = [], premiums: z.infer<typeof bonus>[] = [];
  const employees = new Set<string>(), kinds = new Set<string>(), seen = new Set<string>();
  let advances = 0;
  for (const raw of salaryDocs) {
    const parsed = payroll.safeParse(raw);
    if (!parsed.success) throw new Error('Invalid 1C payroll document');
    const doc = parsed.data;
    if (seen.has(doc.Ref_Key) || !months.includes(doc.МесяцНачисления.slice(0, 7))) throw new Error('Invalid 1C payroll period');
    seen.add(doc.Ref_Key);
    if (doc.ПерваяПоловинаМесяца) { advances++; continue; }
    if (checked(sumLines(doc.Начисления) + sumLines(doc.НачисленияПоДоговорам)) !== cents(doc.Начислено)) {
      throw new Error('Incomplete 1C payroll document');
    }
    for (const l of doc.Начисления) kinds.add(l.Начисление_Key);
    for (const l of [...doc.Начисления, ...doc.НачисленияПоДоговорам]) employees.add(l.Сотрудник_Key);
    salaries.push(doc);
  }
  seen.clear();
  for (const raw of bonusDocs) {
    const parsed = bonus.safeParse(raw);
    if (!parsed.success) throw new Error('Invalid 1C bonus document');
    const doc = parsed.data;
    if (seen.has(doc.Ref_Key) || !months.includes(doc.ПериодРегистрации.slice(0, 7))) throw new Error('Invalid 1C bonus period');
    seen.add(doc.Ref_Key);
    if (sumLines(doc.Начисления) !== cents(doc.Начислено)) throw new Error('Incomplete 1C bonus document');
    for (const l of doc.Начисления) employees.add(l.Сотрудник_Key);
    premiums.push(doc);
  }
  return { months, salaries, premiums, employees, kinds, advances };
}

type Period = Awaited<ReturnType<typeof readPeriod>>;
type Context = {
  source: string; labels: Labels; links: ReadonlyMap<string, string>; descriptions: ReadonlyMap<string, PayrollTypeInfo>;
};

function calculate(data: Period, context: Context) {
  const { labels, source, descriptions, links } = context;
  const people = new Map<string, Employee>();
  const types = new Map<string, Note>();
  const keys = new Map<string, string>();
  let documentBonus = 0;
  const missing: string[] = [];
  const trend = data.months.map(month => {
    const rows = new Map<string, Employee>();
    const unmatched = new Set<'tax' | 'contributions'>();
    // Совпадение вида в разных месяцах не означает повтор начисления.
    const salaryTypes = new Set<string>();
    const salaries = data.salaries.filter(d => d.МесяцНачисления.startsWith(month + '-'));
    for (const doc of salaries) {
      const ids = new Set<string>();
      const add = (item: z.infer<typeof line>, type: string | null) => {
        ids.add(item.Сотрудник_Key);
        const row = employeeRow(rows, item.Сотрудник_Key);
        const amount = cents(item.Результат);
        const key = type ?? 'contract';
        const code = hash(source, key).slice(0, 12);
        if (keys.has(code) && keys.get(code) !== key) throw new Error('Conflicting 1C payroll type');
        keys.set(code, key);
        const note: Note = types.get(code) ?? {
          code, exampleMonth: month, kind: type ? 'payroll' : 'contract', lines: 0, amount: 0,
          ...(type ? classifyType(descriptions.get(type), labels.get(code)) : contractDecision),
        };
        note.amount = checked(note.amount + amount);
        note.lines++;
        types.set(code, note);
        row.accrued = checked(row.accrued + amount);
        const field = component(note);
        row[field] = checked(row[field] + amount);
        if (amount && !note.classification) row.unknown = true;
        if (amount && type && !note.title && note.classification === 'other') row.unnamed = true;
        if (amount && type) salaryTypes.add(item.Сотрудник_Key + ':' + type);
      };
      for (const item of doc.Начисления) add(item, item.Начисление_Key);
      for (const item of doc.НачисленияПоДоговорам) add(item, null);
      for (const [id, charges] of documentCharges(doc, ids, links, unmatched)) addCharges(rows.get(id)!, charges);
    }
    const closed = rows.size > 0;
    for (const doc of data.premiums.filter(d => d.ПериодРегистрации.startsWith(month + '-'))) {
      const ids = new Set<string>();
      for (const item of doc.Начисления) {
        ids.add(item.Сотрудник_Key);
        const row = employeeRow(rows, item.Сотрудник_Key);
        const amount = cents(item.Результат);
        if (amount && salaryTypes.has(item.Сотрудник_Key + ':' + doc.ВидПремии_Key)) row.overlap = true;
        row.accrued = checked(row.accrued + amount);
        row.bonus = checked(row.bonus + amount);
        documentBonus = checked(documentBonus + amount);
      }
      for (const [id, charges] of documentCharges(doc, ids, links, unmatched)) addCharges(rows.get(id)!, charges);
    }
    if (!closed) missing.push(month);
    // Корректировка может относиться к сотруднику из другого документа месяца.
    for (const [id, row] of rows) {
      if (unmatched.has('tax')) row.incomeTax = row.withheld = null;
      if (unmatched.has('contributions')) row.contributions = null;
      addEmployee(employeeRow(people, id), row);
    }
    const { accrued, bonus: premiums, cost } = figures(summarise(rows), closed);
    return { month, accrued, bonus: premiums, cost };
  });
  return {
    documents: { payroll: data.salaries.length, bonus: data.premiums.length },
    trend, missing, people, total: summarise(people), complete: !missing.length,
    documentBonus: data.premiums.length ? rubles(documentBonus) : null,
    types: [...types.values()].map(item => ({ ...item, amount: item.amount / 100 })).sort((a, b) => a.code.localeCompare(b.code)),
  };
}

async function contextFor(reader: OnecReader, labels: Labels, data: Period, previous: Period | null, warnings: string[]) {
  const refs = [...new Set([...data.kinds, ...previous?.kinds ?? []])];
  const staff = [...new Set([...data.employees, ...previous?.employees ?? []])];
  let descriptions = new Map<string, PayrollTypeInfo>(), links = new Map<string, string>();
  if (refs.length) {
    try {
      const metadata = await reader.payrollTypes(refs);
      descriptions = metadata.types;
      if (metadata.taxUnavailable) warnings.push('Коды доходов НДФЛ недоступны. Виды начислений определены по 1С и отметкам владельца. Суммы НДФЛ берутся из расчётов зарплаты.');
    } catch {
      warnings.push('Виды начислений 1С недоступны. Для разбивки зарплаты использованы только сохранённые отметки.');
    }
  }
  if (staff.length) {
    try { links = await reader.payrollPeople(staff); }
    catch { warnings.push('Недоступны связи сотрудников с физлицами в 1С. Часть сумм скрыта.'); }
  }
  return { labels, source: reader.source, descriptions, links };
}

async function payments(reader: OnecReader, from: string, month: string, current: Set<string>, links: Map<string, string>, through: string) {
  try {
    const docs = (await reader.financeDocuments('salaryPayments', month, from))
      .filter(d => typeof d.Date !== 'string' || d.Date.slice(0, 10) <= through);
    const recipients = new Set(docs.flatMap(d => d.ВидОперации === 'ПеречислениеЗаработнойПлатыРаботнику'
      && d.Контрагент_Type === 'StandardODATA.Catalog_ФизическиеЛица' && typeof d.Контрагент === 'string'
      ? [d.Контрагент.toLowerCase()] : []));
    const candidates = [...links].filter(([id, person]) => current.has(id) && recipients.has(person));
    const applicable = new Map<string, string>();
    if (candidates.length) {
      try {
        const unique = await reader.payrollRecipients(candidates.map(([, person]) => person));
        for (const [id, person] of candidates) if (unique.get(person) === id) applicable.set(id, person);
      } catch { /* Суммы остаются только в общем итоге банка. */ }
    }
    return { ...payrollBank(docs, from, month, applicable), docs };
  } catch {
    return { paid: new Map<string, number>(), bankPaid: null, docs: [], warnings: ['Не удалось проверить зарплатные списания банка. Выплаты скрыты.'] };
  }
}

export async function accountingPayrollReport(reader: OnecReader, month: string, labels: Labels = new Map(), from = month,
  today = new Date().toISOString().slice(0, 10)) {
  const { current, prior } = periods(from, month);
  const through = throughDay(month, today);
  const previousMonth = prior[prior.length - 1]!;
  const previousFrom = prior[0]!;
  const warnings: string[] = [];
  // По одному полному снимку каждого набора на интервал вместо запросов на каждый месяц.
  const data = await readPeriod(reader, current);
  const previous = previousFrom < '2000-01' ? null : await readPeriod(reader, prior).catch(() => null);
  const context = await contextFor(reader, labels, data, previous, warnings);
  const now = calculate(data, context);
  let before: ReturnType<typeof calculate> | null = null;
  if (previous) {
    try { before = calculate(previous, context); }
    catch { /* Неполные документы сравнения не должны скрывать текущий расчёт. */ }
  }
  const comparable = before?.complete && !before.total.overlap ? before : null;
  if (!now.complete) warnings.push('Нет итогового расчёта за ' + now.missing.join(', ') + '. Итоги за весь период скрыты.');
  if (data.advances) warnings.push('Авансовые расчёты исключены, чтобы не учитывать первую половину месяца дважды.');
  if (now.total.overlap) warnings.push('У сотрудника совпал вид премии в зарплате и отдельном документе. Спорные суммы и общий итог скрыты до сверки.');
  if (now.total.unknown) warnings.push('Не все виды начислений определены. Там, где разбивка неполная, её суммы скрыты.');
  if (now.total.unnamed) warnings.push('Нет названий части начислений. Подтверждённые премии сохранены, разбивка остальных начислений скрыта.');
  if (now.total.incomeTax === null) warnings.push('Не все удержания удалось связать с сотрудниками и сверить с документами. Неподтверждённые суммы скрыты.');
  if (now.total.contributions === null) warnings.push(now.documents.bonus
    ? 'В документе отдельной премии нет сведений о взносах. Неподтверждённые затраты работодателя скрыты.'
    : 'Часть взносов не подтверждена. Стоимость по этим строкам и общий итог скрыты.');
  if (!comparable) warnings.push('Нет подтверждённого итога за предыдущий период. Сравнение недоступно.');
  else if ([...comparable.people.keys()].some(id => !now.people.has(id))) {
    warnings.push('В таблице показаны сотрудники с начислениями за выбранный период. Итог сравнения включает также тех, кто был только в предыдущем периоде.');
  }
  const [bank, ledger] = await Promise.all([
    payments(reader, from, month, data.employees, context.links, through),
    through < from + '-01' ? null : reader.payrollLedger(from + '-01', through).catch(() => null),
  ]);
  warnings.push(...bank.warnings);
  let reconciliation: PayrollReconciliation | null = null;
  if (ledger) {
    try {
      const net = new Map([...now.people].map(([key, employee]) => {
        const value = figures(employee, now.complete).net;
        return [key, value === null ? null : cents(value)] as const;
      }));
      reconciliation = reconcilePayroll({
        source: reader.source, through, docs: bank.docs, bankTotal: bank.bankPaid, ledger,
        organizations: new Set([...data.salaries, ...data.premiums].map(doc => doc.Организация_Key ?? '')),
        net: netByPerson(net, context.links),
      }, warnings);
    } catch { warnings.push('Не удалось сверить выплаты и остатки счёта 70. Сверка скрыта.'); }
  } else if (through >= from + '-01') {
    warnings.push('Счёт 70 недоступен. Сверка выплат и остатков по физлицам скрыта.');
  } else warnings.push('Выбран будущий период. Сверка выплат пока недоступна.');
  const confirmed = reconciliation ? confirmedCards(reader.source, bank.paid, context.links, reconciliation) : bank.paid;
  if (!reconciliation && bank.paid.size) warnings.push('Прямые выплаты по карточкам показаны по выписке без сверки с проводками.');
  const names = new Map<string, string>();
  const refs = [...now.people.keys()].sort();
  if (refs.length) {
    try {
      for (const p of await reader.partyTitles('Catalog_Сотрудники', refs)) names.set(p.ref, p.title);
    } catch { /* Суммы проверены независимо от доступности справочника. */ }
    if (refs.some(key => !names.get(key))) warnings.push('Часть имён недоступна. Для этих сотрудников показаны условные номера.');
  }
  const rows = refs.map((key, index) => ({
    id: hash(reader.source, 'employee:' + key), employee: names.get(key) || `Сотрудник №${index + 1}`,
    ...figures(now.people.get(key)!, now.complete, comparable?.people.get(key), confirmed.get(key)),
  })).sort((a, b) => a.employee.localeCompare(b.employee, 'ru', { numeric: true }));
  const paid = confirmed.size ? [...confirmed.values()].reduce((a, b) => checked(a + b), 0) : null;
  return {
    source: 'accounting' as const, from, month, previousFrom, previousMonth, asOf: new Date().toISOString(),
    documents: now.documents, trend: now.trend, bankPaid: rubles(bank.bankPaid),
    totals: { ...figures(now.total, now.complete, comparable?.total, paid), documentBonus: now.documentBonus },
    rows, types: now.types, warnings, reconciliation,
  };
}
