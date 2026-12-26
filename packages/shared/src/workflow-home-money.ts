import { caseParts, clientParts, collectible, currencyOf, type HomeRow, type InvoicesByCase } from './workflow-home-model.js';

export interface WorkflowHomeMoney {
  /** Для старых версий клиента это только рубли. Разбивка, если есть, содержит все валюты. */
  sum: number;
  debt: number;
  currencies?: Array<{ currency: string; sum: number; debt: number }>;
}

/** Общий договор относим к его карточке. Если её нет в выборке, к одной
 * видимой сделке. Выбор одинаков на карте и в группах при любой сортировке. */
export function invoiceOwners(rows: readonly HomeRow[]): ReadonlyMap<number, number> {
  const owners = new Map<number, number>();
  for (const row of rows) {
    if (row.type !== 'case') continue;
    owners.set(row.id, row.id);
    for (const id of row.c.moneyOfContracts ?? []) {
      const current = owners.get(id);
      if (current == null || (current !== id && row.id < current)) owners.set(id, row.id);
    }
  }
  return owners;
}

/** План берём из карточек, долг — из уникальных счетов. */
export function workflowHomeTotals(rows: readonly HomeRow[], byCase?: InvoicesByCase, owners = invoiceOwners(rows)): WorkflowHomeMoney {
  const currencies = new Map<string, { currency: string; sum: number; debt: number }>();
  const add = (currency: string, sum: number, debt: number) => {
    const part = currencies.get(currency) ?? { currency, sum: 0, debt: 0 };
    part.sum += sum;
    part.debt += debt;
    currencies.set(currency, part);
  };
  for (const row of rows) {
    if (row.type === 'case' && byCase) {
      add(currencyOf(row.c.currency), row.c.amount ?? 0, 0);
      for (const owner of new Set([row.id, ...(row.c.moneyOfContracts ?? [])])) {
        if (owners.get(owner) !== row.id) continue;
        for (const invoice of byCase.get(owner) ?? []) {
          const debt = collectible(invoice);
          if (debt) add(currencyOf(invoice.inv.currency), 0, debt);
        }
      }
    } else if (row.type === 'invoice') add(currencyOf(row.inv.currency), row.inv.amount ?? 0, collectible(row));
    else for (const part of row.type === 'case' ? caseParts(row) : clientParts(row)) add(part.currency, part.sum, part.debt);
  }
  const rub = currencies.get('RUB');
  return { sum: rub?.sum ?? 0, debt: rub?.debt ?? 0,
    ...(currencies.size > (rub ? 1 : 0) ? { currencies: [...currencies.values()] } : {}) };
}
