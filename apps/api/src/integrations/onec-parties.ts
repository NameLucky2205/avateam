import { requisiteError, type OnecPartiesPreview, type OnecPartiesResult, type OnecPartyCandidate } from '@avateam/shared';
import { pool, tx } from '../db.js';
import { accountId } from '../metamodel.js';
import { can } from '../permissions.js';
import { createRecord, type Viewer } from '../records.js';
import { innKey, linkOnecContracts } from './onec-matching.js';
import { getOnecConnectionStatus, propagateContractLinks } from './onec-documents.js';

/**
 * «Завести клиентов из 1С». Аудит 12.10.2026: у 153 из 282 счетов за 120 дней
 * клиента не было в ERP по ИНН — такие счета не видел никто, а договоры 1С не
 * с чем было сопоставить. Карточки заводятся только по кнопке администратора:
 * сначала предпросмотр, потом явное подтверждение списка ИНН. Ни миграция, ни
 * воркер этого не делают — это создание данных на боевом.
 */
export interface OnecPartyCurrencyAmount {
  currency: string | null;
  amount: number;
}

export interface OnecPartyCandidateWithCurrencies extends OnecPartyCandidate {
  /** Суммы счетов за период по валютам (null — валюта в 1С не указана). */
  invoicedByCurrency?: OnecPartyCurrencyAmount[];
}

export interface OnecPartySourceRow {
  inn: string; name: string | null; full_name: string | null; kpps: string[] | null;
  contracts: number; invoices: number; invoiced: string | null;
  invoiced_by_currency?: Array<{ currency: string | null; amount: number | string }> | null;
  last_at: string | null;
  /** Карточек контрагентов ERP с этим ИНН. */
  cards: number;
}
export interface OnecPartiesPlan extends Omit<OnecPartiesPreview, 'months'> {
  create: OnecPartyCandidateWithCurrencies[];
}

const MAX_TITLE = 500;
/** Аккаунты, у которых заведение уже идёт: двойной клик не заводит карточки дважды. */
const running = new Set<number>();

const clean = (value: string | null | undefined): string | null => value?.trim() ? value.trim().slice(0, MAX_TITLE) : null;
const round2 = (value: number): number => Math.round(value * 100) / 100;

function currencyRank(currency: string | null): number {
  if (currency === 'RUB') return 0;
  if (currency !== null) return 1;
  return 2;
}

function normalizeInvoicedByCurrency(
  raw: OnecPartySourceRow['invoiced_by_currency'],
): OnecPartyCurrencyAmount[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const totals = new Map<string | null, number>();
  for (const entry of raw) {
    const value = Number(entry.amount);
    if (!Number.isFinite(value)) continue;
    const trimmed = entry.currency?.trim().toUpperCase() ?? '';
    const currency = trimmed ? trimmed : null;
    totals.set(currency, (totals.get(currency) ?? 0) + value);
  }
  return [...totals.entries()]
    .map(([currency, amount]) => ({ currency, amount: round2(amount) }))
    .sort((a, b) => currencyRank(a.currency) - currencyRank(b.currency) || (a.currency ?? '').localeCompare(b.currency ?? ''));
}

function candidate(row: OnecPartySourceRow, title: string): OnecPartyCandidateWithCurrencies {
  const fullName = clean(row.full_name);
  const kpps = [...new Set(row.kpps ?? [])];
  const byCurrency = normalizeInvoicedByCurrency(row.invoiced_by_currency);
  // Скалярное invoiced заполняем только для чисто рублёвых сумм, чтобы ни один
  // потребитель не принял сумму в другой валюте или смесь валют за рубли (#580).
  const invoiced = byCurrency !== undefined
    ? (byCurrency.length === 1 && byCurrency[0]!.currency === 'RUB' ? byCurrency[0]!.amount : null)
    : (row.invoiced == null ? null : Number(row.invoiced));
  return {
    inn: row.inn, title,
    // У филиалов разные КПП: какой из них головной, по выгрузке не понять — не выбираем.
    kpp: kpps.length === 1 ? kpps[0]! : null,
    legalName: fullName && fullName !== title ? fullName : null,
    contracts: Number(row.contracts), invoices: Number(row.invoices),
    invoiced,
    ...(byCurrency !== undefined ? { invoicedByCurrency: byCurrency } : {}),
    lastAt: row.last_at,
  };
}

/** Что заведём, что не тронем и почему. Неверный ИНН отбрасывается: по нему всё равно ничего не сопоставится. */
export function planOnecParties(rows: OnecPartySourceRow[]): OnecPartiesPlan {
  const plan: OnecPartiesPlan = { create: [], duplicates: [], unnamed: [], existing: 0 };
  for (const row of rows) {
    if (!innKey(row.inn)) continue;
    const title = clean(row.name) ?? clean(row.full_name);
    const cards = Number(row.cards);
    if (cards >= 2) plan.duplicates.push({ inn: row.inn, title, cards });
    else if (cards === 1) plan.existing += 1;
    else if (!title) plan.unnamed.push(row.inn);
    else plan.create.push(candidate(row, title));
  }
  return plan;
}

/**
 * ИНН клиентов договоров и счетов 1С за последние months месяцев и сколько у
 * каждого карточек в ERP. ИНН сравнивается так же, как в linkOnecContracts —
 * строкой data->>'inn': иначе заведённая карточка не подхватилась бы.
 */
async function sourceRows(acc: number, months: number): Promise<OnecPartySourceRow[]> {
  return (await pool.query<OnecPartySourceRow>(`WITH docs AS (
      SELECT d.payload->>'counterpartyInn' AS inn, NULLIF(trim(d.payload->>'counterpartyName'),'') AS name,
        NULLIF(trim(d.payload->>'counterpartyFullName'),'') AS full_name, NULLIF(trim(d.payload->>'counterpartyKpp'),'') AS kpp,
        d.kind, NULLIF(UPPER(BTRIM(d.currency)), '') AS currency, d.amount, d.issued_at
      FROM document_workflow_external_documents d
      WHERE d.account_id=$1 AND d.provider='onec' AND d.kind IN ('contract','invoice') AND d.state<>'not_in_latest_sync'
        AND d.issued_at >= (current_date - make_interval(months => $2::int))::date
        AND d.payload->>'counterpartyInn' ~ '^[0-9]{10}([0-9]{2})?$'),
    currency_sums AS (
      SELECT inn, currency, sum(amount) AS total
      FROM docs
      WHERE kind='invoice' AND amount IS NOT NULL
      GROUP BY inn, currency),
    currency_agg AS (
      SELECT inn,
        jsonb_agg(
          jsonb_build_object('currency', currency, 'amount', total)
          ORDER BY CASE WHEN currency='RUB' THEN 0 WHEN currency IS NOT NULL THEN 1 ELSE 2 END, currency
        ) AS invoiced_by_currency,
        max(total) FILTER (WHERE currency='RUB') AS rub_invoiced
      FROM currency_sums
      GROUP BY inn),
    -- Карточки — одним проходом по справочнику контрагентов. Было (аудит
    -- 16.10.2026, M6): \`IN (SELECT inn FROM docs)\` планировщик разворачивал в
    -- Nested Loop, и records перечитывались 266 раз — 8,1 с на прод-данных за
    -- 12 месяцев; стало 0,09 с, выдача та же (сверено по md5 строк).
    cards AS MATERIALIZED (
      SELECT r.data->>'inn' AS inn, count(*)::int AS cards
      FROM records r JOIN object_types ot ON ot.id=r.object_type_id AND ot.key='counterparty'
      WHERE r.account_id=$1 AND r.deleted_at IS NULL AND r.data ? 'inn' GROUP BY 1)
    SELECT docs.inn,
      (array_agg(docs.name ORDER BY docs.issued_at DESC) FILTER (WHERE docs.name IS NOT NULL))[1] AS name,
      (array_agg(docs.full_name ORDER BY docs.issued_at DESC) FILTER (WHERE docs.full_name IS NOT NULL))[1] AS full_name,
      array_agg(DISTINCT docs.kpp) FILTER (WHERE docs.kpp IS NOT NULL) AS kpps,
      count(*) FILTER (WHERE docs.kind='contract')::int AS contracts, count(*) FILTER (WHERE docs.kind='invoice')::int AS invoices,
      CASE WHEN jsonb_array_length(COALESCE(ca.invoiced_by_currency, '[]'::jsonb)) = 1
            AND ca.invoiced_by_currency->0->>'currency' = 'RUB'
           THEN ca.rub_invoiced ELSE NULL END AS invoiced,
      COALESCE(ca.invoiced_by_currency, '[]'::jsonb) AS invoiced_by_currency,
      to_char(max(docs.issued_at),'YYYY-MM-DD') AS last_at,
      COALESCE(max(cards.cards),0)::int AS cards
    FROM docs
    LEFT JOIN currency_agg ca ON ca.inn=docs.inn
    LEFT JOIN cards ON cards.inn=docs.inn
    GROUP BY docs.inn, ca.invoiced_by_currency, ca.rub_invoiced
    ORDER BY ca.rub_invoiced DESC NULLS LAST, count(*) FILTER (WHERE docs.kind='invoice') DESC, docs.inn`, [acc, months])).rows;
}

async function requireAdmin(viewer: Viewer): Promise<void> {
  if ((viewer.role !== 'owner' && viewer.role !== 'admin') || !(await can('counterparty', viewer.role, 'create'))) {
    throw Object.assign(new Error('Заводить клиентов из 1С может администратор'), { status: 403 });
  }
}

export async function previewOnecParties(viewer: Viewer, months: number): Promise<OnecPartiesPreview> {
  await requireAdmin(viewer);
  return { months, ...planOnecParties(await sourceRows(await accountId(), months)) };
}

/** Карточка уже есть — например, её завели руками между предпросмотром и подтверждением. */
async function partyExists(acc: number, inn: string): Promise<boolean> {
  return Boolean((await pool.query(`SELECT 1 FROM records r JOIN object_types ot ON ot.id=r.object_type_id AND ot.key='counterparty'
    WHERE r.account_id=$1 AND r.deleted_at IS NULL AND r.data->>'inn'=$2 LIMIT 1`, [acc, inn])).rowCount);
}

async function createParty(acc: number, item: OnecPartyCandidate, viewer: Viewer): Promise<boolean> {
  if (await partyExists(acc, item.inn)) return false;
  // Карточка проходит ту же проверку реквизитов, что и заведённая руками
  // (жучок №118): ИНН с неверной контрольной суммой не заводим — пропуск, а не
  // обрыв всей пачки; КПП не того формата просто не пишем.
  if (requisiteError('inn', item.inn)) return false;
  const kpp = item.kpp && !requisiteError('kpp', item.kpp) ? item.kpp : null;
  const data = { inn: item.inn, ...(kpp ? { kpp } : {}), ...(item.legalName ? { legal_name: item.legalName } : {}) };
  await createRecord({ objectTypeKey: 'counterparty', title: item.title, data, assigneeIds: [] }, viewer.userId);
  return true;
}

/** Новые карточки сразу сопоставляются с договорами 1С — не ждать часовой синхронизации. */
/** Пересопоставить документы 1С с карточками после изменения справочника клиентов. */
export async function relink(acc: number): Promise<void> {
  const { configured, sourceKey } = getOnecConnectionStatus(acc);
  if (!configured || !sourceKey) return;
  await tx(async db => {
    await linkOnecContracts(db, acc, sourceKey);
    await propagateContractLinks(db, acc, sourceKey);
  });
}

/**
 * Заводит карточки только тех ИНН, что администратор видел в предпросмотре и
 * подтвердил, и только если они всё ещё в плане: повторный запуск ничего не
 * дублирует, дубли ИНН не трогает.
 */
export async function applyOnecParties(viewer: Viewer, months: number, inns: string[]): Promise<OnecPartiesResult> {
  await requireAdmin(viewer);
  const acc = await accountId();
  if (running.has(acc)) throw Object.assign(new Error('Клиенты из 1С уже заводятся. Дождитесь окончания.'), { status: 409 });
  running.add(acc);
  try {
    const wanted = new Set(inns);
    const todo = planOnecParties(await sourceRows(acc, months)).create.filter(item => wanted.has(item.inn));
    let created = 0;
    try {
      for (const item of todo) if (await createParty(acc, item, viewer)) created += 1;
    } finally {
      // Упали на середине — заведённые карточки всё равно сопоставляем сразу.
      if (created) await relink(acc);
    }
    return { created, skipped: wanted.size - created, preview: await previewOnecParties(viewer, months) };
  } finally {
    running.delete(acc);
  }
}
