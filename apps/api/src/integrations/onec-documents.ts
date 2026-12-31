import { createHash } from 'node:crypto';
import { z } from 'zod';
import { currentAccountId, tx, type Db } from '../db.js';
import { OnecReader, type OnecDocumentSource } from './onec.js';
import { innKey, linkOnecContracts } from './onec-matching.js';
import { currencyIsoByRef, normalizeOnecPayment } from './onec-payments.js';
import { bankDetailsByInn, fillCounterpartyBanks } from './onec-banks.js';
import { balancesByInn, saveOnecBalances, type PartyBalance } from './onec-balances.js';
import { log } from '../logger.js';

const lg = log('onec-documents');

type Environment = Record<string, string | undefined>;
const REQUIRED = ['ONEC_ACCOUNT_ID', 'ONEC_BASE_URL', 'ONEC_USERNAME', 'ONEC_PASSWORD'] as const;
const EMPTY_REF = '00000000-0000-0000-0000-000000000000';
const uuid = z.guid();
const flights = new Map<number, Promise<OnecImportResult>>();

export const ONEC_NOT_CONFIGURED_MESSAGE = 'Подключение к 1С не настроено';

/**
 * Превращает ошибку открытия клиента 1С в единое русскоязычное сообщение без
 * дублей и без английской строки `1C connection is not assigned to this account`.
 */
export function formatOnecConfigError(error: unknown): string {
  const raw = error instanceof Error ? error.message.trim() : '';
  if (
    !raw
    || raw === ONEC_NOT_CONFIGURED_MESSAGE
    || /^1C connection is not assigned to this account$/i.test(raw)
    || /^Подключение к 1С не настроено(?::\s*(?:1C connection is not assigned to this account|Подключение к 1С не настроено))?$/i.test(raw)
  ) {
    return ONEC_NOT_CONFIGURED_MESSAGE;
  }
  return `${ONEC_NOT_CONFIGURED_MESSAGE}: ${raw}`;
}

export interface OnecConnectionStatus {
  configured: boolean;
  status: 'configured' | 'not_configured' | 'account_mismatch' | 'invalid_configuration';
  missing: string[];
  sourceKey: string | null;
}

interface OnecTenantConfig {
  accountId: number;
  baseUrl: string;
  accountingBaseUrl?: string;
  username: string;
  password: string;
}

/**
 * Разбор мультитенантного реестра подключений 1С из `ONEC_TENANTS_JSON`.
 * Формат: массив `[{ accountId, baseUrl, accountingBaseUrl?, username, password }]`
 * или объект `{ "<accountId>": { baseUrl, accountingBaseUrl?, username, password } }`.
 */
function parseOnecTenantConfig(accountId: number, env: Environment): OnecTenantConfig | null {
  const raw = env.ONEC_TENANTS_JSON?.trim();
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    let candidate: Record<string, unknown> | undefined;
    if (Array.isArray(parsed)) {
      candidate = parsed.find(
        (item): item is Record<string, unknown> =>
          typeof item === 'object' && item !== null && Number((item as Record<string, unknown>).accountId) === accountId,
      );
    } else if (typeof parsed === 'object' && parsed !== null) {
      const entry = (parsed as Record<string, unknown>)[String(accountId)];
      if (typeof entry === 'object' && entry !== null) candidate = entry as Record<string, unknown>;
    }
    if (!candidate) return null;
    const baseUrl = typeof candidate.baseUrl === 'string' ? candidate.baseUrl.trim() : '';
    const accountingBaseUrl = typeof candidate.accountingBaseUrl === 'string' ? candidate.accountingBaseUrl.trim() : undefined;
    const username = typeof candidate.username === 'string' ? candidate.username.trim() : '';
    const password = typeof candidate.password === 'string' ? candidate.password.trim() : '';
    if (!baseUrl || !username || !password) return null;
    return { accountId, baseUrl, ...(accountingBaseUrl ? { accountingBaseUrl } : {}), username, password };
  } catch {
    return null;
  }
}

function effectiveEnvForAccount(accountId: number, env: Environment): Environment {
  const tenant = parseOnecTenantConfig(accountId, env);
  if (!tenant) return env;
  // Тенант из ONEC_TENANTS_JSON не должен наследовать глобальные настройки
  // 1С:Бухгалтерии другого аккаунта (#481).
  const {
    ONEC_ACCOUNTING_BASE_URL: _globalAccountingBaseUrl,
    ONEC_ACCOUNTING_USERNAME: _globalAccountingUsername,
    ONEC_ACCOUNTING_PASSWORD: _globalAccountingPassword,
    ...rest
  } = env;
  return {
    ...rest,
    ONEC_ACCOUNT_ID: String(tenant.accountId),
    ONEC_BASE_URL: tenant.baseUrl,
    ...(tenant.accountingBaseUrl ? { ONEC_ACCOUNTING_BASE_URL: tenant.accountingBaseUrl } : {}),
    ONEC_USERNAME: tenant.username,
    ONEC_PASSWORD: tenant.password,
  };
}

function connection(accountId: number, env: Environment): { reader: OnecReader; sourceKey: string } {
  const resolved = effectiveEnvForAccount(accountId, env);
  if (!Number.isSafeInteger(accountId) || accountId <= 0
    || !/^\d+$/.test(resolved.ONEC_ACCOUNT_ID ?? '') || Number(resolved.ONEC_ACCOUNT_ID) !== accountId
    || !resolved.ONEC_BASE_URL?.trim() || !resolved.ONEC_USERNAME?.trim() || !resolved.ONEC_PASSWORD?.trim()) {
    throw new Error(ONEC_NOT_CONFIGURED_MESSAGE);
  }
  const reader = new OnecReader({
    baseUrl: resolved.ONEC_BASE_URL, username: resolved.ONEC_USERNAME, password: resolved.ONEC_PASSWORD,
  });
  return { reader, sourceKey: createHash('sha256').update(reader.source).digest('hex') };
}

/** Читатель 1С этого аккаунта; бросает, если подключение не настроено или закреплено за другим. */
export function onecReaderFor(accountId: number, env: Environment = process.env): OnecReader {
  return connection(accountId, env).reader;
}

/** У Бухгалтерии своя публикация. Общие с УНФ только техучётка и привязка
 * к аккаунту ERP. Нельзя подставить адрес УНФ, даже если БП не настроена. */
export function accountingReaderFor(accountId: number, env: Environment = process.env): OnecReader {
  const resolved = effectiveEnvForAccount(accountId, env);
  const { reader } = connection(accountId, {
    ONEC_ACCOUNT_ID: resolved.ONEC_ACCOUNT_ID, ONEC_BASE_URL: resolved.ONEC_ACCOUNTING_BASE_URL,
    ONEC_USERNAME: resolved.ONEC_USERNAME, ONEC_PASSWORD: resolved.ONEC_PASSWORD,
  });
  const primary = resolved.ONEC_BASE_URL && URL.canParse(resolved.ONEC_BASE_URL)
    ? new URL(resolved.ONEC_BASE_URL).href.replace(/\/?$/, '/') : null;
  if (!new URL(reader.source).pathname.startsWith('/a/ea/') || reader.source === primary) {
    throw new Error('Invalid 1C accounting source');
  }
  return reader;
}

/** No URLs, account names or credentials leave the server in the status DTO. */
export function getOnecConnectionStatus(accountId: number, env: Environment = process.env): OnecConnectionStatus {
  const resolved = effectiveEnvForAccount(accountId, env);
  const missing = REQUIRED.filter(key => !resolved[key]?.trim());
  if (missing.length) return { configured: false, status: 'not_configured', missing, sourceKey: null };
  if (Number(resolved.ONEC_ACCOUNT_ID) !== accountId) {
    return { configured: false, status: 'account_mismatch', missing: [], sourceKey: null };
  }
  try {
    const { sourceKey } = connection(accountId, resolved);
    return { configured: true, status: 'configured', missing: [], sourceKey };
  } catch { return { configured: false, status: 'invalid_configuration', missing: [], sourceKey: null }; }
}

export function sourceRef(row: Record<string, unknown>, fields: string[]): string | null {
  const refs = new Set<string>();
  for (const key of fields) {
    const value = row[key];
    if (value == null || value === '' || value === EMPTY_REF) continue;
    const parsed = uuid.safeParse(value);
    if (!parsed.success) throw new Error(`Invalid 1C reference: ${key}`);
    refs.add(parsed.data.toLowerCase());
  }
  if (refs.size > 1) throw new Error('Conflicting 1C document references');
  return [...refs][0] ?? null;
}

export function dateOnly(value: unknown): string | null {
  if (value == null || value === '') return null;
  if (typeof value !== 'string') throw new Error('Invalid 1C document date');
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?)?$/.exec(value);
  if (!m) throw new Error('Invalid 1C document date');
  if (m[1] === '0001') return null; // 1C's empty date is not a real contract date.
  const text = `${m[1]}-${m[2]}-${m[3]}`;
  const instant = new Date(`${text}T00:00:00Z`);
  if (!Number.isFinite(instant.getTime()) || instant.toISOString().slice(0, 10) !== text) throw new Error('Invalid 1C document date');
  return text;
}

export function amount(value: unknown): string | null {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' && typeof value !== 'number') throw new Error('Invalid 1C document amount');
  if (typeof value === 'number' && (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER)) {
    throw new Error('Invalid 1C document amount');
  }
  const text = String(value).trim();
  if (!/^\d{1,16}(?:\.\d{1,2})?$/.test(text)) throw new Error('Invalid 1C document amount');
  return text;
}

export function text(value: unknown, limit: number): string | null {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, limit) : null;
}

export interface OnecNormalizedDocument {
  kind: 'contract' | 'invoice' | 'payment';
  externalId: string;
  externalContractId: string | null;
  number: string | null;
  issuedAt: string | null;
  dueAt: string | null;
  currency: string | null;
  amount: string | null;
  paidAmount: null;
  state: 'source_record' | 'posted' | 'draft';
  payload: Record<string, unknown>;
}

/** Contract «Сумма» 0 in УНФ means «not set», not a free contract. */
function contractAmount(value: unknown): string | null {
  const parsed = amount(value);
  return parsed != null && Number(parsed) === 0 ? null : parsed;
}

/** Only explicit fields become facts. A posted invoice does not prove payment or a signature. */
/** Карточка клиента из справочника 1С: по ней «Завести клиентов из 1С» создаёт контрагента ERP. */
export interface OnecPartyName { name: string | null; fullName: string | null; kpp: string | null }

export interface OnecLookups {
  innByParty?: ReadonlyMap<string, string>;
  /** Ref_Key справочника валют → ISO-код, полученный из цифрового кода 1С. */
  currencyByRef?: ReadonlyMap<string, string>;
  /** Ref_Key контрагента → название и КПП. */
  partyByRef?: ReadonlyMap<string, OnecPartyName>;
}

/** Ref_Key контрагента → название, полное наименование и КПП из справочника 1С. */
export function partyNamesByRef(parties: ReadonlyArray<{ Ref_Key: string; Description: string; НаименованиеПолное: string; КПП: string }>): Map<string, OnecPartyName> {
  return new Map(parties.map(party => [party.Ref_Key.toLowerCase(), {
    name: text(party.Description, 500), fullName: text(party.НаименованиеПолное, 1000), kpp: text(party.КПП, 20),
  }]));
}

export function normalizeOnecDocument(kind: 'contract' | 'invoice', row: OnecDocumentSource,
  lookups: OnecLookups = {}): OnecNormalizedDocument {
  const { innByParty = new Map(), currencyByRef = new Map(), partyByRef = new Map() } = lookups;
  const externalId = uuid.parse(row.Ref_Key).toLowerCase();
  if (externalId === EMPTY_REF || row.DeletionMark || row.IsFolder) throw new Error('Invalid 1C document identity');
  const externalContractId = kind === 'invoice' ? sourceRef(row, ['ДоговорКонтрагента_Key', 'Договор_Key']) : null;
  // In УНФ the contract's owner (the counterparty) is exposed as plain `Owner`.
  const counterpartyRef = sourceRef(row, kind === 'contract' ? ['Контрагент_Key', 'Владелец_Key', 'Owner'] : ['Контрагент_Key']);
  const currencyRef = sourceRef(row, ['ВалютаДокумента_Key', 'Валюта_Key']);
  // Currency comes only from the source: an explicit code or the 1C currency directory.
  const currencyCode = text(row.КодВалюты, 3)?.toUpperCase() ?? null;
  const currency = currencyCode && /^[A-Z]{3}$/.test(currencyCode) ? currencyCode
    : currencyRef ? currencyByRef.get(currencyRef) ?? null : null;
  return {
    kind, externalId, externalContractId,
    number: kind === 'invoice' ? text(row.Number, 200) : text(row.НомерДоговора, 200) ?? text(row.Номер, 200),
    issuedAt: kind === 'invoice' ? dateOnly(row.Date) : dateOnly(row.ДатаДоговора ?? row.Дата),
    dueAt: kind === 'invoice' ? dateOnly(row.ОплатаДо) : null, currency, paidAmount: null,
    amount: kind === 'invoice' ? amount(row.СуммаДокумента) : contractAmount(row.Сумма ?? row.СуммаДокумента),
    state: kind === 'invoice' && typeof row.Posted === 'boolean' ? (row.Posted ? 'posted' : 'draft') : 'source_record',
    payload: {
      description: text(row.Description, 1000), counterpartyRef, currencyRef,
      counterpartyInn: counterpartyRef ? innByParty.get(counterpartyRef) ?? null : null,
      ...partyNamePayload(counterpartyRef ? partyByRef.get(counterpartyRef) : undefined),
      dataVersion: text(row.DataVersion, 100),
      // Knowing which fields the source exposes helps configure a mapping without storing a full document body.
      sourceFields: Object.keys(row).sort(),
    },
  };
}

function partyNamePayload(party: OnecPartyName | undefined): Record<string, string | null> {
  return { counterpartyName: party?.name ?? null, counterpartyFullName: party?.fullName ?? null, counterpartyKpp: party?.kpp ?? null };
}

export interface OnecImportResult {
  sourceKey: string;
  contracts: number;
  invoices: number;
  payments: number;
  /** Карточек контрагентов, где заполнены пустые банковские реквизиты. */
  banksFilled?: number;
  linked: number;
  unmapped: number;
  syncedAt: string;
}

/**
 * Счета и оплаты получают карточку своего договора 1С — его действующую
 * привязку (ручную, иначе автоматическую: обе лежат в record_id договора).
 * Every sync recomputes invoice links from explicit contract references,
 * including removed/changed references. contractIds — только эти договоры:
 * так ручная привязка сразу переносит их счета, не дожидаясь синхронизации.
 */
export async function propagateContractLinks(db: Db, accountId: number, sourceKey: string, contractIds?: string[]): Promise<void> {
  const params: unknown[] = [accountId, sourceKey];
  const only = contractIds ? ` AND i.external_contract_id = ANY($${params.push(contractIds)}::text[])` : '';
  await db.query(`UPDATE document_workflow_external_documents i SET record_id=(
      SELECT c.record_id FROM document_workflow_external_documents c
      JOIN records r ON r.id=c.record_id AND r.account_id=c.account_id AND r.deleted_at IS NULL
      WHERE c.account_id=i.account_id AND c.provider=i.provider AND c.source_key=i.source_key
        AND c.kind='contract' AND c.external_id=i.external_contract_id)
    WHERE i.account_id=$1 AND i.provider='onec' AND i.source_key=$2 AND i.kind IN ('invoice','payment')${only}`, params);
  // Взыскание следует за счётом при ручной и автоматической перепривязке договора 1С (#554).
  await db.query(`UPDATE crm_collections c SET record_id=i.record_id
    FROM document_workflow_external_documents i
    WHERE c.account_id=$1 AND c.invoice_id=i.id
      AND i.account_id=$1 AND i.provider='onec' AND i.source_key=$2 AND i.kind='invoice'
      AND i.record_id IS NOT NULL AND c.record_id IS DISTINCT FROM i.record_id${only}`, params);
}

/** Caller supplies a transaction: imported snapshots and invoice links commit together. */
export async function saveOnecSnapshot(db: Db, accountId: number, sourceKey: string,
  documents: OnecNormalizedDocument[], syncedAt: string,
  linkContracts?: (db: Db) => Promise<void>): Promise<OnecImportResult> {
  if (!Number.isSafeInteger(accountId) || accountId <= 0 || !/^[a-f0-9]{64}$/.test(sourceKey)) throw new Error('Invalid 1C import scope');
  const seen = new Set<string>();
  for (const doc of documents) {
    const key = `${doc.kind}:${doc.externalId}`;
    if (seen.has(key)) throw new Error('Duplicate document in 1C snapshot');
    seen.add(key);
  }
  // Межпроцессная блокировка транзакции (API ↔ worker): flights в памяти одного
  // процесса не сериализует параллельные снимки 1С из разных процессов.
  await db.query(
    `SELECT pg_advisory_xact_lock(hashtextextended('onec_snapshot:' || $1::text || ':' || $2, 0))`,
    [accountId, sourceKey],
  );
  // A single statement per bounded batch avoids thousands of individual DB round trips.
  for (let start = 0; start < documents.length; start += 200) {
    const batch = documents.slice(start, start + 200);
    await db.query(`INSERT INTO document_workflow_external_documents
      (account_id,provider,source_key,kind,external_id,external_contract_id,number,issued_at,due_at,currency,amount,paid_amount,state,synced_at,payload)
      SELECT $1,'onec',$2,x.kind,x."externalId",x."externalContractId",COALESCE(x.number,''),x."issuedAt",x."dueAt",x.currency,x.amount,NULL,x.state,$4,x.payload
      FROM jsonb_to_recordset($3::jsonb) AS x(kind text,"externalId" text,"externalContractId" text,number text,
        "issuedAt" date,"dueAt" date,currency text,amount numeric,state text,payload jsonb)
      ON CONFLICT (account_id,provider,source_key,kind,external_id) DO UPDATE SET
        external_contract_id=EXCLUDED.external_contract_id,number=EXCLUDED.number,issued_at=EXCLUDED.issued_at,
        due_at=EXCLUDED.due_at,currency=EXCLUDED.currency,amount=EXCLUDED.amount,paid_amount=EXCLUDED.paid_amount,
        state=EXCLUDED.state,synced_at=EXCLUDED.synced_at,payload=EXCLUDED.payload`,
    [accountId, sourceKey, JSON.stringify(batch), syncedAt]);
  }
  // Every document of this snapshot was just stamped with syncedAt; anything older left the source.
  await db.query(`UPDATE document_workflow_external_documents SET state='not_in_latest_sync'
    WHERE account_id=$1 AND provider='onec' AND source_key=$2 AND kind IN ('contract','invoice','payment')
      AND synced_at<>$3::timestamptz`, [accountId, sourceKey, syncedAt]);
  if (linkContracts) await linkContracts(db);
  await propagateContractLinks(db, accountId, sourceKey);
  // Оплачено по счёту — сумма строк поступлений, где 1С явно указала этот счёт.
  await db.query(`WITH paid AS (
      SELECT payload->>'invoiceRef' AS ref, SUM(amount) AS total FROM document_workflow_external_documents
      WHERE account_id=$1 AND provider='onec' AND source_key=$2 AND kind='payment' AND state<>'not_in_latest_sync'
        AND payload->>'invoiceRef' IS NOT NULL GROUP BY 1)
    UPDATE document_workflow_external_documents i SET paid_amount=m.total
    FROM (SELECT d.id, COALESCE(p.total, 0) AS total FROM document_workflow_external_documents d
      LEFT JOIN paid p ON p.ref=d.external_id
      WHERE d.account_id=$1 AND d.provider='onec' AND d.source_key=$2 AND d.kind='invoice') m
    WHERE i.id=m.id AND i.paid_amount IS DISTINCT FROM m.total`, [accountId, sourceKey]);
  const counts = await db.query<{ linked: string; unmapped: string }>(`SELECT
    count(*) FILTER (WHERE record_id IS NOT NULL)::text AS linked,
    count(*) FILTER (WHERE record_id IS NULL)::text AS unmapped
    FROM document_workflow_external_documents
    WHERE account_id=$1 AND provider='onec' AND source_key=$2 AND kind IN ('contract','invoice','payment') AND state<>'not_in_latest_sync'`, [accountId, sourceKey]);
  return { sourceKey, contracts: documents.filter(d => d.kind === 'contract').length,
    invoices: documents.filter(d => d.kind === 'invoice').length,
    payments: documents.filter(d => d.kind === 'payment').length,
    linked: Number(counts.rows[0]?.linked ?? 0), unmapped: Number(counts.rows[0]?.unmapped ?? 0), syncedAt };
}

/** Run only from an authenticated administrator handler in its existing account context. */
export async function importOnecDocuments(accountId: number): Promise<OnecImportResult> {
  if (currentAccountId() !== accountId) throw Object.assign(new Error('Account context required'), { status: 403 });
  const status = getOnecConnectionStatus(accountId);
  if (!status.configured) throw Object.assign(new Error('Подключение 1С для этого аккаунта не настроено'), { status: 503 });
  const pending = flights.get(accountId);
  if (pending) return pending;
  const run = (async () => {
    const { reader, sourceKey } = connection(accountId, process.env);
    // No database transaction or connection stays open while waiting for the provider.
    const parties = await reader.counterparties();
    const innByParty = new Map<string, string>();
    for (const party of parties) {
      const inn = innKey(party.ИНН);
      if (inn) innByParty.set(party.Ref_Key, inn);
    }
    const currencyByRef = currencyIsoByRef(await reader.currencies());
    const lookups = { innByParty, currencyByRef, partyByRef: partyNamesByRef(parties) };
    const contracts = await reader.contracts();
    const invoices = await reader.invoices();
    const payments = await reader.payments();
    const documents = [...contracts.map(row => normalizeOnecDocument('contract', row, lookups)),
      ...invoices.map(row => normalizeOnecDocument('invoice', row, lookups)),
      ...payments.flatMap(row => normalizeOnecPayment(row, lookups))];
    const banks = bankDetailsByInn(parties, await reader.bankAccounts(), await reader.banks());
    // Сальдо для сверки — дополнение: не прочитались остатки — документы всё
    // равно сохраняем, а прежний снимок остатков остаётся.
    let balances: PartyBalance[] | null = null;
    try { balances = balancesByInn(await reader.customerBalances(), innByParty); }
    catch (error) { lg.warn({ err: error }, '1c balances skipped'); }
    const syncedAt = new Date().toISOString();
    return tx(async db => {
      const result = await saveOnecSnapshot(db, accountId, sourceKey, documents, syncedAt,
        linked => linkOnecContracts(linked, accountId, sourceKey));
      if (balances) await saveOnecBalances(db, accountId, sourceKey, balances, syncedAt);
      return { ...result, banksFilled: await fillCounterpartyBanks(db, accountId, banks) };
    });
  })();
  flights.set(accountId, run);
  try { return await run; } finally { if (flights.get(accountId) === run) flights.delete(accountId); }
}
