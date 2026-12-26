import { createHash } from 'node:crypto';
import type { OnecDocumentSource } from '../integrations/onec.js';
import type { PayrollLedger } from '../integrations/onec-payroll-ledger.js';
import { cents, checked, plus, rubles } from './payroll-detail.js';
import { matchPayments } from './payroll-payments.js';

type Money = number | null;
export interface PayrollReconciliation {
  through: string;
  bankTotal: Money; matched: Money; unallocated: Money;
  documents: number; matchedDocuments: number; statementDocuments: number; statements: number;
  direct: Money; byStatement: Money; employerOwes: Money; employeeOwes: Money;
  rows: Array<{
    id: string; employee: string; net: Money; opening: Money; credit: Money; debit: Money; closing: Money;
    direct: Money; byStatement: Money; paid: Money;
    payments: Array<{ date: string; kind: 'direct' | 'statement'; amount: number; statements: number }>;
  }>;
}

interface ReconciliationContext {
  source: string;
  through: string;
  bankTotal: Money;
  docs: readonly OnecDocumentSource[];
  organizations: ReadonlySet<string>;
  // Нетто — сумма расчётов по карточкам, выплаты и сальдо относятся к физлицу.
  net: ReadonlyMap<string, Money>;
  ledger: PayrollLedger;
}

export function throughDay(month: string, today: string) {
  const end = new Date(month + '-01T00:00:00Z');
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  const last = end.toISOString().slice(0, 10);
  return today < last ? today : last;
}

const personId = (source: string, key: string) => createHash('sha256').update(source + '|person:' + key).digest('hex');

// Карточке сотрудника можно приписать только однозначную часть прямых переводов.
// Повторяем тот же отбор, что и на листе сверки, включая исключение спорных списаний.
export function confirmedCards(source: string, paid: ReadonlyMap<string, number>, links: ReadonlyMap<string, string>,
  reconciliation: PayrollReconciliation) {
  const amounts = new Map(reconciliation.rows.map(row => [row.id, row.direct]));
  const result = new Map<string, number>();
  for (const [employee, bankAmount] of paid) {
    const key = links.get(employee);
    const amount = key && amounts.get(personId(source, key));
    if (amount && cents(amount) <= bankAmount) result.set(employee, cents(amount));
  }
  return result;
}

export function reconcilePayroll(ctx: ReconciliationContext, warnings: string[]): PayrollReconciliation | null {
  const { docs, net, ledger, bankTotal, through } = ctx;
  const organizations = new Set(ctx.organizations);
  for (const doc of docs) organizations.add(String(doc.Организация_Key ?? '').toLowerCase());
  for (const row of ledger.postings ?? []) organizations.add(row.organization);
  for (const row of ledger.balances ?? []) organizations.add(row.organization);
  if (organizations.size > 1 || organizations.has('')) {
    warnings.push('Не удалось подтвердить единую организацию для начислений, выплат и счёта 70. Сверка скрыта.');
    return null;
  }

  const matched = ledger.postings && bankTotal !== null ? matchPayments(docs, ledger.postings, bankTotal) : null;
  const balances = new Map(ledger.balances?.map(b => [b.person, b]));
  const persons = new Set([...balances.keys(), ...matched?.people.keys() ?? [], ...net.keys()]);
  // Все нули при пустом ответе регистра не подтверждают отсутствие задолженности.
  const verified = balances.size > 0 && [...matched?.people.keys() ?? []].every(key => balances.has(key));
  if (!verified) warnings.push('Остатки счёта 70 не подтверждены. Задолженность не рассчитана.');
  if (bankTotal !== null && !matched) warnings.push('Проводки по выплатам недоступны. Распределение списаний по людям скрыто.');
  if (matched && matched.matchedDocuments !== docs.length) {
    warnings.push('Не все списания совпали с проводками и ссылками на ведомости. По людям показаны только подтверждённые выплаты.');
  }
  if (!verified && !matched) return null;
  let employerOwes = 0, employeeOwes = 0;
  let unnamed = false;
  const rows = [...persons].sort().map((key, index) => {
    const balance = verified ? balances.get(key) : undefined;
    if (balance) {
      employerOwes = checked(employerOwes + Math.max(balance.closing, 0));
      employeeOwes = checked(employeeOwes + Math.max(-balance.closing, 0));
    }
    const items = matched?.people.get(key) ?? [];
    const amounts = { direct: 0, statement: 0 };
    for (const item of items) amounts[item.kind] = checked(amounts[item.kind] + item.amount);
    const complete = matched && matched.matchedDocuments === docs.length;
    const direct = complete || amounts.direct ? amounts.direct : null;
    const byStatement = complete || amounts.statement ? amounts.statement : null;
    const paid = complete || items.length ? checked(amounts.direct + amounts.statement) : null;
    const name = ledger.names.get(key);
    if (!name) unnamed = true;
    return {
      id: personId(ctx.source, key),
      employee: name || 'Получатель №' + (index + 1), net: rubles(net.get(key) ?? null),
      opening: rubles(balance?.opening ?? null), credit: rubles(balance?.credit ?? null),
      debit: rubles(balance?.debit ?? null), closing: rubles(balance?.closing ?? null),
      direct: rubles(direct), byStatement: rubles(byStatement), paid: rubles(paid),
      payments: items.map(p => ({ ...p, amount: p.amount / 100 })).sort((a, b) => b.date.localeCompare(a.date)),
    };
  });
  if (unnamed) warnings.push('Часть имён для сверки недоступна. Таким получателям присвоены условные номера.');
  return {
    through, bankTotal: rubles(bankTotal), documents: docs.length, matchedDocuments: matched?.matchedDocuments ?? 0,
    statementDocuments: matched?.statementDocuments ?? 0, statements: matched?.statements ?? 0,
    matched: rubles(matched?.matched ?? null), unallocated: rubles(matched?.unallocated ?? null),
    byStatement: rubles(matched?.byStatement ?? null), direct: rubles(matched?.direct ?? null),
    employeeOwes: verified ? rubles(employeeOwes) : null, employerOwes: verified ? rubles(employerOwes) : null,
    rows: rows.sort((a, b) => a.employee.localeCompare(b.employee, 'ru', { numeric: true })),
  };
}

export function netByPerson(net: ReadonlyMap<string, Money>, links: ReadonlyMap<string, string>) {
  const result = new Map<string, Money>();
  for (const [employee, value] of net) {
    const person = links.get(employee);
    // При неполной связи одна из карточек того же человека могла быть пропущена.
    if (!person) return new Map<string, Money>();
    result.set(person, result.has(person) ? plus(result.get(person)!, value) : value);
  }
  return result;
}
