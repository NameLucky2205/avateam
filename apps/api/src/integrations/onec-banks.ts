import type { Db } from '../db.js';
import type { OnecDocumentSource, OnecParty } from './onec.js';
import { innKey } from './onec-matching.js';

export interface BankDetails { bank_name: string; bank_bik: string; bank_account: string; bank_corr: string }

const OWNER_IS_PARTY = 'StandardODATA.Catalog_Контрагенты';
// Счета клиентов: расчётные 40… и казначейские 03…; транзитные вроде 47416 не берём.
const str = (value: unknown): string => typeof value === 'string' ? value.trim() : '';

/**
 * Реквизиты для карточки: счёт по умолчанию из 1С, а если его нет — единственный
 * действующий счёт контрагента. Из нескольких счетов без пометки не выбираем.
 */
export function bankDetailsByInn(parties: OnecParty[], accounts: OnecDocumentSource[], banks: OnecDocumentSource[]): Map<string, BankDetails> {
  const bankByRef = new Map(banks.map(bank => [bank.Ref_Key.toLowerCase(), bank]));
  const accountsByOwner = new Map<string, OnecDocumentSource[]>();
  for (const account of accounts) {
    if (account.Owner_Type !== OWNER_IS_PARTY || account.Недействителен === true || !/^(40|03)\d{18}$/.test(str(account.НомерСчета))) continue;
    const owner = str(account.Owner).toLowerCase();
    accountsByOwner.set(owner, [...(accountsByOwner.get(owner) ?? []), account]);
  }
  const result = new Map<string, BankDetails>();
  const ambiguous = new Set<string>();
  for (const party of parties) {
    const inn = innKey(party.ИНН);
    const own = accountsByOwner.get(party.Ref_Key.toLowerCase()) ?? [];
    const preferred = str(party.БанковскийСчетПоУмолчанию_Key).toLowerCase();
    const account = own.find(item => item.Ref_Key.toLowerCase() === preferred) ?? (own.length === 1 ? own[0] : undefined);
    const bank = account ? bankByRef.get(str(account.Банк_Key).toLowerCase()) : undefined;
    if (!inn || !account || !bank || !/^\d{9}$/.test(str(bank.Code))) continue;
    // Один ИНН у нескольких карточек 1С с разными счетами — не выбираем ни один.
    const details = { bank_name: str(bank.Description), bank_bik: str(bank.Code), bank_account: str(account.НомерСчета), bank_corr: str(bank.КоррСчет) };
    const known = result.get(inn);
    if (ambiguous.has(inn) || (known && known.bank_account !== details.bank_account)) { ambiguous.add(inn); result.delete(inn); continue; }
    result.set(inn, details);
  }
  return result;
}

/** Заполняет реквизиты только там, где расчётного счёта в карточке ещё нет. */
export async function fillCounterpartyBanks(db: Db, accountId: number, details: Map<string, BankDetails>): Promise<number> {
  const rows = [...details].map(([inn, bank]) => ({ inn, bank: { ...bank, bank_source: '1С' } }));
  if (!rows.length) return 0;
  const result = await db.query(`WITH unique_inn AS (
      SELECT r.data->>'inn' AS inn, min(r.id) AS id
      FROM records r JOIN object_types ot ON ot.id=r.object_type_id AND ot.key='counterparty'
      WHERE r.account_id=$1 AND r.deleted_at IS NULL AND r.data ? 'inn'
      GROUP BY 1 HAVING count(*)=1)
    UPDATE records r SET data=r.data || x.bank, updated_at=now()
    FROM jsonb_to_recordset($2::jsonb) AS x(inn text, bank jsonb)
    JOIN unique_inn u ON u.inn=x.inn
    WHERE r.id=u.id AND COALESCE(r.data->>'bank_account','')=''`, [accountId, JSON.stringify(rows)]);
  return result.rowCount ?? 0;
}
