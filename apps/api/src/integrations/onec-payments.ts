import { z } from 'zod';
import type { OnecDocumentSource } from './onec.js';
import { amount, dateOnly, sourceRef, text, type OnecLookups, type OnecNormalizedDocument } from './onec-documents.js';

/** Цифровой код валюты 1С (ОКВ) → ISO 4217. Незнакомый код остаётся без валюты. */
const ISO_BY_NUMERIC: Record<string, string> = {
  '643': 'RUB', '840': 'USD', '978': 'EUR', '156': 'CNY', '398': 'KZT', '933': 'BYN',
};

export function currencyIsoByRef(rows: Array<{ Ref_Key: string; Code: string }>): Map<string, string> {
  const map = new Map<string, string>();
  for (const row of rows) {
    const iso = ISO_BY_NUMERIC[row.Code.padStart(3, '0')];
    if (iso) map.set(row.Ref_Key.toLowerCase(), iso);
  }
  return map;
}

const lineSchema = z.object({ LineNumber: z.union([z.string(), z.number()]) }).passthrough();

/**
 * Поступление разбивается на строки расшифровки: у каждой свой договор, счёт и
 * сумма. Строка — отдельный факт оплаты; так оплату одним платежом по двум
 * договорам не приходится делить вручную.
 */
export function normalizeOnecPayment(row: OnecDocumentSource, lookups: OnecLookups = {}): OnecNormalizedDocument[] {
  const ref = z.string().uuid().parse(row.Ref_Key).toLowerCase();
  if (row.DeletionMark || row.Posted === false) throw new Error('Invalid 1C payment');
  const lines = z.array(lineSchema).parse(row.РасшифровкаПлатежа ?? []);
  const counterpartyRef = sourceRef(row, ['Контрагент_Key']);
  const currencyRef = sourceRef(row, ['ВалютаДенежныхСредств_Key']);
  const currency = currencyRef ? lookups.currencyByRef?.get(currencyRef) ?? null : null;
  const counterpartyInn = counterpartyRef ? lookups.innByParty?.get(counterpartyRef) ?? null : null;
  return lines.map(line => ({
    kind: 'payment' as const,
    externalId: `${ref}:${String(line.LineNumber).trim()}`,
    externalContractId: sourceRef(line, ['Договор_Key']),
    number: text(row.Number, 200),
    issuedAt: dateOnly(row.Date),
    dueAt: null, currency, paidAmount: null,
    amount: amount(line.СуммаПлатежа),
    state: 'posted' as const,
    payload: { paymentRef: ref, invoiceRef: sourceRef(line, ['СчетНаОплату']), counterpartyRef, counterpartyInn, currencyRef },
  }));
}
