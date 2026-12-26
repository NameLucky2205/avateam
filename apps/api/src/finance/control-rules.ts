import { createHash } from 'node:crypto';

interface DisplayPayment {
  source: 'accounting' | 'unf';
  direction: 'income' | 'outcome';
  date: string;
  amount: number;
  currency: string;
  party: string;
  document: string;
  purpose: string;
}

export interface ControlPayment extends DisplayPayment {
  fingerprint: string;
  partyRef: string | null;
  org: string;
  currencyRef: string;
  contracts: string[];
  allocations: { invoice: string | null; agreement: string | null }[];
  basis: string | null;
  operation: string;
}

export interface ControlReceipt {
  ref: string; org: string; party: string | null; currency: string;
  agreement: string | null; invoice: string | null; amount: number;
}

export interface ControlFinding extends DisplayPayment {
  id: string;
  kind: 'reconciliation' | 'duplicate' | 'closing' | 'agreement' | 'recurring';
  severity: 'high' | 'normal';
  label: string;
  description: string;
}

export const hash = (...values: unknown[]) => createHash('sha256').update(JSON.stringify(values)).digest('hex');
const purpose = (p: ControlPayment) => p.purpose.trim().toLowerCase().replace(/\s+/gu, ' ');
function partyName(p: ControlPayment) {
  return p.party.toLowerCase().replace(/ё/g, 'е').replace(/["«»„“”]/g, '')
    .replace(/[\s,]+/gu, ' ').trim().replace(/^(.+) (ооо|ао|пао|оао|зао|ип)$/, '$2 $1');
}

function finding(month: string, kind: ControlFinding['kind'], payment: ControlPayment,
  label: string, description: string, evidence: string[] = []): ControlFinding {
  const { source, direction, date, amount, currency, party, document, purpose } = payment;
  // Привязываем проверку к содержимому операции. Изменение документа не должно
  // наследовать закрытие прежнего вопроса. Сбой справочника имён ключ не меняет.
  return {
    id: hash(kind, month, payment.fingerprint, evidence.sort()), kind,
    severity: kind === 'duplicate' || kind === 'recurring' ? 'high' : 'normal', label, description,
    source, direction, date, amount, currency: currency || 'валюта неизвестна', party, document, purpose,
  };
}

function group<T>(rows: T[], key: (row: T) => string) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const k = key(row);
    const list = groups.get(k) ?? [];
    list.push(row);
    groups.set(k, list);
  }
  return groups;
}

/** Пара — только одно однозначное совпадение в каждой базе. Номера и
 * локальные ссылки между базами не сравниваем. Короткие назначения вроде
 * «оплата» при одинаковой сумме и дате не считаем доказательством. */
export function reconcile(month: string, accounting: ControlPayment[], unf: ControlPayment[], out: ControlFinding[]) {
  const key = (p: ControlPayment) => hash(p.direction, p.date, p.amount, p.currency, purpose(p));
  const left = group(accounting, key);
  const right = group(unf, key);
  let matched = 0;
  let exactPayments = 0;
  for (const k of new Set([...left.keys(), ...right.keys()])) {
    const a = left.get(k) ?? [], b = right.get(k) ?? [];
    const peers = [...a, ...b];
    const sample = peers[0]!;
    const known = !!sample.currency && purpose(sample).length > 20;
    const pair = known && a.length === 1 && b.length === 1;
    if (pair) {
      exactPayments++;
      const party = partyName(a[0]!);
      if (party && party === partyName(b[0]!)) {
        matched++;
        continue;
      }
    }
    const reason = !known ? 'Недостаточно данных для сверки валюты или назначения платежа.'
      : pair ? 'Реквизиты платежа совпали, но совпадение контрагентов не подтверждено.'
      : a.length && b.length ? 'Несколько кандидатов с одинаковыми реквизитами. Уточните номера документов.'
        : 'Проверьте направление, дату, валюту, сумму и назначение платежа во второй базе.';
    const context = hash(k, peers.map(p => p.fingerprint).sort());
    for (const p of peers) {
      const other = p.source === 'accounting' ? 'УНФ' : 'Бухгалтерии';
      const candidate = pair ? (p.source === 'accounting' ? b[0] : a[0]) : null;
      const hint = candidate ? ' Сверьте документ № ' + (candidate.document || '—') + ' (' + (candidate.party || 'без названия') + ').' : '';
      out.push(finding(month, 'reconciliation', p, 'Нет однозначной пары в ' + other, reason + hint, [context]));
    }
  }
  return { matched, exactPayments, accountingOnly: accounting.length - matched, unfOnly: unf.length - matched };
}

const supplier = (p: ControlPayment) => p.direction === 'outcome' && p.operation === 'ОплатаПоставщику';
const scope = (p: ControlPayment) => hash(p.org, p.partyRef, p.currencyRef);

export function checkDocuments(month: string, bank: ControlPayment[], receipts: ControlReceipt[] | null, out: ControlFinding[]) {
  const bySupplier = receipts && group(receipts, r => hash(r.org, r.party, r.currency));
  for (const p of bank) {
    const purchase = supplier(p);
    if (!purchase && !(p.direction === 'income' && p.operation === 'ОплатаПокупателя')) continue;
    if (!p.contracts.length) {
      out.push(finding(month, 'agreement', p, 'Не указан договор',
        'Ссылка на договор отсутствует в документе и строках расшифровки. Проверьте, нужен ли договор для этой оплаты.'));
    }
    if (!purchase || !bySupplier) continue;
    const candidates = p.partyRef ? bySupplier.get(scope(p)) ?? [] : [];
    // Лишь ссылка на поступление или общий счёт с поставщиком дают
    // прямую связь. Сходство сумм само по себе вопрос не закрывает.
    const linked = p.allocations.length && p.allocations.every(({ invoice, agreement }) =>
      candidates.some(r => (!agreement || r.agreement === agreement)
        && ((p.allocations.length === 1 && r.ref === p.basis) || (invoice && r.invoice === invoice))));
    if (linked) continue;
    const similar = candidates.filter(r => r.amount === p.amount && r.agreement && p.contracts.includes(r.agreement));
    const hint = similar.length ? 'Есть поступление на ту же сумму по договору. Сверьте его вручную.'
      : 'Проверьте аванс, акт или накладную, в том числе за другие месяцы.';
    out.push(finding(month, 'closing', p, 'Проверьте закрывающие документы',
      'В выбранном и предыдущем месяце не подтверждена связь с проведённым поступлением по документу или счёту. ' + hint,
      similar.map(r => r.ref)));
  }

  const payments = bank.filter(p => p.partyRef && p.amount > 0 && supplier(p) && purpose(p).length > 20);
  for (const duplicates of group(payments, p => hash(scope(p), p.date, p.amount, purpose(p), p.contracts)).values()) {
    if (duplicates.length < 2) continue;
    duplicates.sort((a, b) => a.fingerprint.localeCompare(b.fingerprint));
    const docs = duplicates.slice(0, 10).map(p => p.document || 'без номера').join(', ')
      + (duplicates.length > 10 ? ' и ещё ' + (duplicates.length - 10) : '');
    out.push(finding(month, 'duplicate', duplicates[0]!, 'Возможная повторная оплата',
      'Совпадают поставщик, дата, сумма, валюта и назначение. Сверьте документы № ' + docs + '.',
      duplicates.map(p => p.fingerprint)));
  }
}

const categories: [RegExp, string][] = [
  [/электроэнерги|электроснабжени/i, 'Электроэнергия'],
  [/водоснабжени|водоотведени|за воду|водоканал/i, 'Вода'],
  [/газоснабжени|за газ(?:\s|$)/i, 'Газ'],
  [/теплоснабжени|отоплени/i, 'Отопление'],
  [/аренд/i, 'Аренда'],
  [/интернет|телефон|услуги связи/i, 'Связь'],
  [/хостинг|облачн\S* сервис/i, 'Облачные услуги'],
];
const category = (p: ControlPayment) => categories.find(([test]) => test.test(p.purpose))?.[1];

export interface RecurringPayment {
  id: string; party: string; label: string; currency: string;
  status: 'paid' | 'expected' | 'missing' | 'check';
  history: Array<{ month: string; amount: number | null }>;
}

/** Два месяца из трёх для известных категорий. Для остальных — три подряд
 * с близкой суммой по одному договору. При нескольких списаниях в месяц
 * по одному признаку регулярность не предполагаем. */
export function checkRecurring(months: string[], payments: ControlPayment[], today: string, out: ControlFinding[]) {
  const month = months[months.length - 1]!;
  const rows: RecurringPayment[] = [];
  const eligible = payments.filter(p => supplier(p) && p.partyRef && p.amount > 0 && p.contracts.length <= 1);
  const groups = group(eligible, p => hash(scope(p), p.contracts, category(p) ?? ''));
  for (const [key, list] of groups) {
    const byMonth = group(list, p => p.date.slice(0, 7));
    const past = months.slice(0, -1).map(m => byMonth.get(m) ?? []);
    const paid = past.flat();
    if (paid.length < 2 || past.some(group => group.length > 1)) continue;
    const last = paid[paid.length - 1]!;
    const label = category(last);
    const amounts = paid.map(p => p.amount);
    if (!label && (paid.length !== 3 || !last.contracts.length || Math.max(...amounts) > Math.min(...amounts) * 1.1)) continue;
    const latestDay = Math.max(...paid.map(p => Number(p.date.slice(8))));
    const late = month < today.slice(0, 7) || (month === today.slice(0, 7) && Number(today.slice(8)) > latestDay + 3);
    const current = byMonth.get(month) ?? [];
    const unusual = !label && current.length > 0 && !current.some(p =>
      Math.max(...amounts, p.amount) <= Math.min(...amounts, p.amount) * 1.1);
    const status = unusual ? 'check' : current.length ? 'paid' : late ? 'missing' : 'expected';
    const title = label ?? 'Регулярная оплата по договору';
    const history = months.map(m => {
      const items = byMonth.get(m);
      const cents = items?.reduce((total, p) => total + Math.round(p.amount * 100), 0);
      if (cents !== undefined && !Number.isSafeInteger(cents)) throw new Error('1C recurring amount overflow');
      return { month: m, amount: cents === undefined ? null : cents / 100 };
    });
    rows.push({ id: hash(month, key), label: title, party: last.party, currency: last.currency || 'валюта неизвестна', status, history });
    if (status === 'check') {
      out.push(finding(month, 'recurring', current[0]!, title + ' · сверьте сумму',
        'Ни один платёж не соответствует обычной сумме за три предыдущих месяца. Проверьте сумму и назначение.',
        list.map(p => p.fingerprint)));
    } else if (status === 'missing') {
      out.push(finding(month, 'recurring', last, title + ' · платёж не найден',
        'Проверьте оплату за выбранный месяц. Показаны реквизиты последнего платежа. Договорной срок не проверялся.',
        paid.map(p => p.fingerprint)));
    }
  }
  return rows.sort((a, b) => a.party.localeCompare(b.party, 'ru') || a.label.localeCompare(b.label, 'ru'));
}
