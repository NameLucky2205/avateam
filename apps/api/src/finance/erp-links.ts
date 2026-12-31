// Best-effort сопоставление строк финансовых отчётов 1С (долги, платёжный
// календарь, расшифровка платежей) с карточками ERP (контрагент, сделка или
// договор). Ошибка чтения или несопоставленная строка никогда не роняет отчёт.

import { t } from '@avateam/shared';
import { pool, type Db } from '../db.js';
import type { OnecMoneyRecord } from '../integrations/onec.js';
import { log } from '../logger.js';
import type { CalendarItem } from './calendar-model.js';
import type { DebtRow } from './debts-model.js';
import type { MoneyPayment } from './money-details.js';

const lg = log('finance-erp-links');

const CYR_UPPER = 'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ';
const CYR_LOWER = 'абвгдеёжзийклмнопрстуфхцчшщъыьэюя';
/** Регистронезависимая нормализация ASCII + кириллицы независимо от LC_CTYPE базы. */
const sqlNorm = (expr: string) =>
  `translate(lower(regexp_replace(btrim(${expr}), '\\s+', ' ', 'g')), '${CYR_UPPER}', '${CYR_LOWER}')`;
const sqlLower = (expr: string) =>
  `translate(lower(btrim(${expr})), '${CYR_UPPER}', '${CYR_LOWER}')`;

const PLACEHOLDER_NAME_KEYS = [
  'Контрагент не указан',
  'Без названия в 1С',
  'Без контрагента',
] as const;

export function normalizePartyName(value: string | null | undefined): string | null {
  if (!value) return null;
  const normalized = value.trim().replace(/\s+/g, ' ').toLowerCase();
  if (!normalized) return null;
  for (const key of PLACEHOLDER_NAME_KEYS) {
    if (normalized === key.toLowerCase() || normalized === t(key).toLowerCase()) return null;
  }
  return normalized;
}

function normalizeRef(value: string | null | undefined): string | null {
  const clean = value?.trim().toLowerCase() ?? '';
  return clean || null;
}

function toPositiveId(value: unknown): number | null {
  if (value == null) return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

interface PartyResolution {
  byRef: Map<string, { counterpartyId: number | null; caseId: number | null }>;
  byName: Map<string, number>;
}

/**
 * Разрешает контрагентов 1С в карточки ERP внутри аккаунта:
 * 1) по `payload->>'counterpartyRef'` в `document_workflow_external_documents`
 *    (прямая ссылка `counterparty_id`, либо по уникальному ИНН в `records`);
 * 2) для ненайденных — по однозначному совпадению названия / `legal_name`.
 */
async function resolveCounterparties(
  accountId: number,
  inputs: ReadonlyArray<{ partyRef: string | null; partyName: string | null }>,
  db: Db = pool,
): Promise<PartyResolution> {
  const byRef = new Map<string, { counterpartyId: number | null; caseId: number | null }>();
  const byName = new Map<string, number>();
  if (accountId <= 0 || inputs.length === 0) return { byRef, byName };

  const refs = [...new Set(inputs.map((i) => normalizeRef(i.partyRef)).filter((r): r is string => r !== null))];
  if (refs.length > 0) {
    const { rows } = await db.query<{
      partyRef: string;
      counterpartyId: number | string | null;
      caseId: number | string | null;
    }>(
      `WITH docs AS (
         SELECT lower(d.payload->>'counterpartyRef') AS party_ref,
                cp.id AS cp_id,
                rec.id AS rec_id,
                NULLIF(btrim(d.payload->>'counterpartyInn'), '') AS inn
           FROM document_workflow_external_documents d
           LEFT JOIN records rec
             ON rec.id = d.record_id AND rec.account_id = d.account_id AND rec.deleted_at IS NULL
           LEFT JOIN records cp
             ON cp.id = COALESCE(d.counterparty_id, rec.counterparty_id)
            AND cp.account_id = d.account_id AND cp.deleted_at IS NULL
          WHERE d.account_id = $1
            AND d.provider = 'onec'
            AND lower(d.payload->>'counterpartyRef') = ANY($2::text[])
       ),
       missing_inns AS (
         SELECT DISTINCT inn FROM docs WHERE inn IS NOT NULL AND cp_id IS NULL
       ),
       unique_inn AS (
         SELECT btrim(r.data->>'inn') AS inn, min(r.id) AS id
           FROM records r
           JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'counterparty'
          WHERE r.account_id = $1
            AND r.deleted_at IS NULL
            AND r.data ? 'inn'
            AND btrim(r.data->>'inn') IN (SELECT inn FROM missing_inns)
          GROUP BY 1
         HAVING count(*) = 1
       )
       SELECT docs.party_ref AS "partyRef",
              CASE WHEN count(DISTINCT COALESCE(docs.cp_id, ui.id)) = 1
                   THEN min(COALESCE(docs.cp_id, ui.id))
                   ELSE NULL END AS "counterpartyId",
              CASE WHEN count(DISTINCT docs.rec_id) = 1
                   THEN min(docs.rec_id)
                   ELSE NULL END AS "caseId"
         FROM docs
         LEFT JOIN unique_inn ui ON ui.inn = docs.inn AND docs.cp_id IS NULL
        GROUP BY docs.party_ref`,
      [accountId, refs],
    );
    for (const row of rows) {
      byRef.set(row.partyRef, {
        counterpartyId: toPositiveId(row.counterpartyId),
        caseId: toPositiveId(row.caseId),
      });
    }
  }

  const unresolvedNames = [...new Set(
    inputs
      .filter((i) => {
        const ref = normalizeRef(i.partyRef);
        return !ref || byRef.get(ref)?.counterpartyId == null;
      })
      .map((i) => normalizePartyName(i.partyName))
      .filter((n): n is string => n !== null),
  )];

  if (unresolvedNames.length > 0) {
    const { rows } = await db.query<{ normName: string; counterpartyId: number | string }>(
      `WITH candidates AS (
         SELECT ${sqlNorm('r.title')} AS norm_name, r.id
           FROM records r
           JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'counterparty'
          WHERE r.account_id = $1
            AND r.deleted_at IS NULL
            AND ${sqlNorm('r.title')} = ANY($2::text[])
         UNION
         SELECT ${sqlNorm("r.data->>'legal_name'")} AS norm_name, r.id
           FROM records r
           JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'counterparty'
          WHERE r.account_id = $1
            AND r.deleted_at IS NULL
            AND r.data ? 'legal_name'
            AND ${sqlNorm("r.data->>'legal_name'")} = ANY($2::text[])
         UNION
         SELECT ${sqlNorm("d.payload->>'counterpartyName'")} AS norm_name, cp.id
           FROM document_workflow_external_documents d
           JOIN records cp ON cp.id = d.counterparty_id AND cp.account_id = d.account_id AND cp.deleted_at IS NULL
          WHERE d.account_id = $1
            AND d.provider = 'onec'
            AND d.payload ? 'counterpartyName'
            AND ${sqlNorm("d.payload->>'counterpartyName'")} = ANY($2::text[])
       )
       SELECT norm_name AS "normName", min(id) AS "counterpartyId"
         FROM candidates
        GROUP BY norm_name
       HAVING count(DISTINCT id) = 1`,
      [accountId, unresolvedNames],
    );
    for (const row of rows) {
      const id = toPositiveId(row.counterpartyId);
      if (id != null) byName.set(row.normName, id);
    }
  }

  return { byRef, byName };
}

/** Обогатить строки отчёта «Долги» ссылками на контрагента и (если однозначно) договор/сделку ERP. */
export async function enrichDebtsRows(
  accountId: number,
  rows: readonly DebtRow[],
  db: Db = pool,
): Promise<DebtRow[]> {
  if (accountId <= 0 || rows.length === 0) return [...rows];
  try {
    const resolved = await resolveCounterparties(
      accountId,
      rows.map((r) => ({ partyRef: r.ref, partyName: r.title })),
      db,
    );
    return rows.map((row) => {
      const ref = normalizeRef(row.ref);
      const fromRef = ref ? resolved.byRef.get(ref) : undefined;
      const name = normalizePartyName(row.title);
      const counterpartyId = fromRef?.counterpartyId ?? (name ? resolved.byName.get(name) ?? null : null);
      const caseId = fromRef?.caseId ?? null;
      return { ...row, counterpartyId, caseId };
    });
  } catch (err) {
    lg.warn({ err, accountId }, 'Не удалось сопоставить строки долгов с карточками ERP');
    return [...rows];
  }
}

/** Обогатить счета платёжного календаря ссылками на договор/сделку и контрагента ERP. */
export async function enrichCalendarItems(
  accountId: number,
  items: readonly CalendarItem[],
  db: Db = pool,
): Promise<CalendarItem[]> {
  if (accountId <= 0 || items.length === 0) return [...items];
  try {
    const byInvoiceRef = new Map<string, { caseId: number | null; counterpartyId: number | null }>();
    const invoiceRefs = [...new Set(items.map((i) => normalizeRef(i.ref)).filter((r): r is string => r !== null))];

    if (invoiceRefs.length > 0) {
      const { rows } = await db.query<{
        externalId: string;
        caseId: number | string | null;
        counterpartyId: number | string | null;
      }>(
        `SELECT lower(d.external_id) AS "externalId",
                CASE WHEN count(DISTINCT rec.id) = 1 THEN min(rec.id) ELSE NULL END AS "caseId",
                CASE WHEN count(DISTINCT cp.id) = 1 THEN min(cp.id) ELSE NULL END AS "counterpartyId"
           FROM document_workflow_external_documents d
           LEFT JOIN records rec
             ON rec.id = d.record_id AND rec.account_id = d.account_id AND rec.deleted_at IS NULL
           LEFT JOIN records cp
             ON cp.id = COALESCE(d.counterparty_id, rec.counterparty_id)
            AND cp.account_id = d.account_id AND cp.deleted_at IS NULL
          WHERE d.account_id = $1
            AND d.provider = 'onec'
            AND d.kind = 'invoice'
            AND lower(d.external_id) = ANY($2::text[])
          GROUP BY lower(d.external_id)`,
        [accountId, invoiceRefs],
      );
      for (const row of rows) {
        byInvoiceRef.set(row.externalId, {
          caseId: toPositiveId(row.caseId),
          counterpartyId: toPositiveId(row.counterpartyId),
        });
      }
    }

    // Резервный поиск по (номер счёта, дата) для счетов покупателям без совпадения по Ref_Key.
    const byNumberDate = new Map<string, { caseId: number | null; counterpartyId: number | null }>();
    const unmatchedNumbers = [...new Set(
      items
        .filter((i) => {
          if (i.kind !== 'income') return false;
          const ref = normalizeRef(i.ref);
          return (!ref || !byInvoiceRef.has(ref)) && i.number.trim() && /^\d{4}-\d{2}-\d{2}$/.test(i.date);
        })
        .map((i) => i.number.trim().toLowerCase()),
    )];

    if (unmatchedNumbers.length > 0) {
      const { rows } = await db.query<{
        key: string;
        caseId: number | string | null;
        counterpartyId: number | string | null;
      }>(
        `SELECT ${sqlLower('d.number')} || '|' || to_char(d.issued_at, 'YYYY-MM-DD') AS key,
                min(rec.id) AS "caseId",
                min(cp.id) AS "counterpartyId"
           FROM document_workflow_external_documents d
           LEFT JOIN records rec
             ON rec.id = d.record_id AND rec.account_id = d.account_id AND rec.deleted_at IS NULL
           LEFT JOIN records cp
             ON cp.id = COALESCE(d.counterparty_id, rec.counterparty_id)
            AND cp.account_id = d.account_id AND cp.deleted_at IS NULL
          WHERE d.account_id = $1
            AND d.provider = 'onec'
            AND d.kind = 'invoice'
            AND d.state <> 'not_in_latest_sync'
            AND d.issued_at IS NOT NULL
            AND ${sqlLower('d.number')} = ANY($2::text[])
          GROUP BY 1
         HAVING count(*) = 1`,
        [accountId, unmatchedNumbers],
      );
      for (const row of rows) {
        byNumberDate.set(row.key, {
          caseId: toPositiveId(row.caseId),
          counterpartyId: toPositiveId(row.counterpartyId),
        });
      }
    }

    const preliminary = items.map((item) => {
      const ref = normalizeRef(item.ref);
      const fromRef = ref ? byInvoiceRef.get(ref) : undefined;
      const numKey = item.kind === 'income' && item.number.trim()
        ? `${item.number.trim().toLowerCase()}|${item.date}`
        : null;
      const fromNum = !fromRef && numKey ? byNumberDate.get(numKey) : undefined;
      return {
        item,
        caseId: fromRef?.caseId ?? fromNum?.caseId ?? null,
        counterpartyId: fromRef?.counterpartyId ?? fromNum?.counterpartyId ?? null,
      };
    });

    const missingParties = preliminary
      .filter((entry) => entry.counterpartyId === null)
      .map((entry) => ({ partyRef: entry.item.partyRef, partyName: entry.item.party }));
    const resolvedParties = missingParties.length > 0
      ? await resolveCounterparties(accountId, missingParties, db)
      : { byRef: new Map(), byName: new Map() };

    return preliminary.map(({ item, caseId, counterpartyId }) => {
      if (counterpartyId !== null) return { ...item, counterpartyId, caseId };
      const pRef = normalizeRef(item.partyRef);
      const pName = normalizePartyName(item.party);
      const resolvedCp = (pRef ? resolvedParties.byRef.get(pRef)?.counterpartyId : null)
        ?? (pName ? resolvedParties.byName.get(pName) ?? null : null);
      return { ...item, counterpartyId: resolvedCp, caseId };
    });
  } catch (err) {
    lg.warn({ err, accountId }, 'Не удалось сопоставить счета календаря с карточками ERP');
    return [...items];
  }
}

/** Обогатить строки расшифровки «Денег» ссылками на контрагента и договор/сделку ERP. */
export async function enrichMoneyPayments(
  accountId: number,
  entries: ReadonlyArray<{ record: OnecMoneyRecord; payment: MoneyPayment }>,
  db: Db = pool,
): Promise<MoneyPayment[]> {
  if (accountId <= 0 || entries.length === 0) return entries.map((e) => e.payment);
  try {
    const byDocRef = new Map<string, { caseId: number | null; counterpartyId: number | null }>();
    const docRefs = [...new Set(
      entries.map((e) => normalizeRef(e.record.document.ref)).filter((r): r is string => r !== null),
    )];

    if (docRefs.length > 0) {
      const { rows } = await db.query<{
        docRef: string;
        caseId: number | string | null;
        counterpartyId: number | string | null;
      }>(
        `SELECT COALESCE(NULLIF(lower(d.payload->>'paymentRef'), ''), lower(split_part(d.external_id, ':', 1))) AS "docRef",
                CASE WHEN count(DISTINCT rec.id) = 1 THEN min(rec.id) ELSE NULL END AS "caseId",
                CASE WHEN count(DISTINCT cp.id) = 1 THEN min(cp.id) ELSE NULL END AS "counterpartyId"
           FROM document_workflow_external_documents d
           LEFT JOIN records rec
             ON rec.id = d.record_id AND rec.account_id = d.account_id AND rec.deleted_at IS NULL
           LEFT JOIN records cp
             ON cp.id = COALESCE(d.counterparty_id, rec.counterparty_id)
            AND cp.account_id = d.account_id AND cp.deleted_at IS NULL
          WHERE d.account_id = $1
            AND d.provider = 'onec'
            AND d.kind = 'payment'
            AND (
              lower(d.payload->>'paymentRef') = ANY($2::text[])
              OR lower(split_part(d.external_id, ':', 1)) = ANY($2::text[])
            )
          GROUP BY 1`,
        [accountId, docRefs],
      );
      for (const row of rows) {
        byDocRef.set(row.docRef, {
          caseId: toPositiveId(row.caseId),
          counterpartyId: toPositiveId(row.counterpartyId),
        });
      }
    }

    const preliminary = entries.map((entry) => {
      const docRef = normalizeRef(entry.record.document.ref);
      const fromDoc = docRef ? byDocRef.get(docRef) : undefined;
      return {
        entry,
        caseId: fromDoc?.caseId ?? null,
        counterpartyId: fromDoc?.counterpartyId ?? null,
      };
    });

    const missingParties = preliminary
      .filter((p) => p.counterpartyId === null && p.entry.record.party.catalog === 'Catalog_Контрагенты')
      .map((p) => ({ partyRef: p.entry.record.party.ref, partyName: p.entry.payment.party }));
    const resolvedParties = missingParties.length > 0
      ? await resolveCounterparties(accountId, missingParties, db)
      : { byRef: new Map(), byName: new Map() };

    return preliminary.map(({ entry, caseId, counterpartyId }) => {
      if (counterpartyId !== null || entry.record.party.catalog !== 'Catalog_Контрагенты') {
        return { ...entry.payment, counterpartyId, caseId };
      }
      const pRef = normalizeRef(entry.record.party.ref);
      const pName = normalizePartyName(entry.payment.party);
      const resolvedCp = (pRef ? resolvedParties.byRef.get(pRef)?.counterpartyId : null)
        ?? (pName ? resolvedParties.byName.get(pName) ?? null : null);
      return { ...entry.payment, counterpartyId: resolvedCp, caseId };
    });
  } catch (err) {
    lg.warn({ err, accountId }, 'Не удалось сопоставить платежи с карточками ERP');
    return entries.map((e) => e.payment);
  }
}
