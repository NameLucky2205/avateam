// Подсказки DaData: организации, адреса и банки.
//
// Зачем через сервер, а не прямо из браузера: ключ DaData — платный доступ к
// счётчику запросов, и в клиентском коде он становится общим достоянием. Здесь
// он остаётся в окружении API, а браузер ходит на наши ручки.
//
// Ключи (кабинет dadata.ru → API-ключи):
//   DADATA_API_KEY — обязателен, им подписаны подсказки;
//   DADATA_SECRET  — нужен только стандартизации (cleanup), подсказкам не нужен.
import type { PartyRaw } from './party-data.js';
import { log } from '../logger.js';
import { t } from '@avateam/shared';

const lg = log('dadata');

const SUGGEST_BASE = 'https://suggestions.dadata.ru/suggestions/api/4_1/rs';
/** Дольше человек ждать подсказку не будет — лучше честно сказать, что не успели. */
const TIMEOUT_MS = 5000;
/** Столько подсказок показываем по умолчанию: больше в выпадающий список не влезает. */
const DEFAULT_COUNT = 7;
const MAX_COUNT = 20;

export interface PartySuggestion {
  /** Краткое имя: ООО «Ромашка». */
  value: string;
  fullName: string;
  inn: string;
  kpp: string;
  ogrn: string;
  /** Адрес из ЕГРЮЛ одной строкой. */
  address: string;
  ceo: string | null;
  /** Статус в ЕГРЮЛ по-русски — тем же словарём, что и поле карточки. */
  status: string | null;
  /** Юрлицо или индивидуальный предприниматель. */
  kind: 'legal' | 'individual' | null;
}

export interface AddressSuggestion {
  value: string;
  postalCode: string | null;
  city: string | null;
}

export interface BankSuggestion {
  value: string;
  bic: string;
  /** Корреспондентский счёт: без него платёжку не заполнить. */
  correspondentAccount: string | null;
  address: string | null;
}

/** Ключ задан? По этому признаку фронт прячет поиск, а не показывает битую кнопку. */
export function dadataConfigured(): boolean {
  return Boolean(process.env.DADATA_API_KEY);
}

/**
 * Статус из ЕГРЮЛ словами карточки.
 *
 * DaData отдаёт ACTIVE/LIQUIDATING/…, а в поле «Статус в ЕГРЮЛ» лежит список
 * русских значений (миграция 0097). Незнакомый статус не выдумываем: пусть поле
 * останется пустым, чем в нём появится значение, которого нет в списке.
 */
function statusOf(raw: unknown): string | null {
  const known: Record<string, string> = {
    ACTIVE: 'Действующая',
    LIQUIDATING: 'Ликвидируется',
    LIQUIDATED: 'Ликвидирована',
    BANKRUPT: 'Банкротство',
    REORGANIZING: 'Реорганизуется',
  };
  return typeof raw === 'string' ? (known[raw] ?? null) : null;
}

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function nullable(value: unknown): string | null {
  const s = str(value);
  return s.length ? s : null;
}

/** Один запрос к DaData: ключ, таймаут и понятный отказ вместо стектрейса. */
async function ask(path: string, body: Record<string, unknown>): Promise<unknown> {
  const key = process.env.DADATA_API_KEY;
  if (!key) {
    throw Object.assign(
      new Error('Подсказки DaData не настроены: в окружении API нет DADATA_API_KEY'),
      { status: 503 },
    );
  }

  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`${SUGGEST_BASE}/${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Token ${key}`,
      },
      body: JSON.stringify(body),
      signal: abort.signal,
    });
  } catch (e) {
    const timedOut = e instanceof Error && e.name === 'AbortError';
    lg.warn(`запрос ${path} не удался: ${e instanceof Error ? e.message : String(e)}`);
    throw Object.assign(
      new Error(timedOut ? 'DaData не ответила за 5 секунд' : 'DaData недоступна'),
      { status: 504 },
    );
  } finally {
    clearTimeout(timer);
  }

  if (res.status === 401 || res.status === 403) {
    lg.warn(`ключ отклонён на ${path}: HTTP ${res.status}`);
    throw Object.assign(new Error('DaData отклонила ключ — проверьте DADATA_API_KEY'), { status: 502 });
  }
  if (res.status === 429) {
    throw Object.assign(new Error('Исчерпан суточный лимит запросов DaData'), { status: 429 });
  }
  if (!res.ok) {
    lg.warn(`неожиданный ответ ${path}: HTTP ${res.status}`);
    throw Object.assign(new Error(t('DaData ответила HTTP {v0}', { v0: res.status })), { status: 502 });
  }
  return res.json();
}

function suggestionsOf(payload: unknown): Array<Record<string, unknown>> {
  const list = (payload as { suggestions?: unknown } | null)?.suggestions;
  if (!Array.isArray(list)) return [];
  return list.filter((s): s is Record<string, unknown> => !!s && typeof s === 'object');
}

function toParty(s: Record<string, unknown>): PartySuggestion {
  const data = (s.data ?? {}) as Record<string, unknown>;
  const name = (data.name ?? {}) as Record<string, unknown>;
  const address = (data.address ?? {}) as Record<string, unknown>;
  const management = (data.management ?? {}) as Record<string, unknown>;
  const state = (data.state ?? {}) as Record<string, unknown>;
  const type = str(data.type);
  return {
    value: str(s.value) || str(name.short_with_opf),
    fullName: str(name.full_with_opf) || str(s.value),
    inn: str(data.inn),
    kpp: str(data.kpp),
    ogrn: str(data.ogrn),
    address: str(address.value) || str((address as { unrestricted_value?: unknown }).unrestricted_value),
    // У ИП руководителя нет — там фамилия предпринимателя в наименовании.
    ceo: nullable(management.name),
    status: statusOf(state.status),
    kind: type === 'LEGAL' ? 'legal' : type === 'INDIVIDUAL' ? 'individual' : null,
  };
}

function normalizedCount(count: number | undefined): number {
  if (!count || !Number.isFinite(count)) return DEFAULT_COUNT;
  return Math.min(Math.max(Math.trunc(count), 1), MAX_COUNT);
}

/** Организации по названию или ИНН — то, что человек печатает в карточке. */
export async function suggestParty(query: string, count?: number): Promise<PartySuggestion[]> {
  const payload = await ask('suggest/party', { query, count: normalizedCount(count) });
  return suggestionsOf(payload).map(toParty);
}

/**
 * Организация по ИНН — точное попадание, а не список похожих.
 *
 * Отдаём массив: у одного ИНН бывает несколько КПП (головная организация и
 * обособленные подразделения), и выбирать должен человек.
 */
export async function findPartyByInn(inn: string, kpp?: string): Promise<PartySuggestion[]> {
  const body: Record<string, unknown> = { query: inn, count: MAX_COUNT };
  if (kpp) body.kpp = kpp;
  const payload = await ask('findById/party', body);
  return suggestionsOf(payload).map(toParty);
}

export async function suggestAddress(query: string, count?: number): Promise<AddressSuggestion[]> {
  const payload = await ask('suggest/address', { query, count: normalizedCount(count) });
  return suggestionsOf(payload).map((s) => {
    const data = (s.data ?? {}) as Record<string, unknown>;
    return {
      value: str(s.value),
      postalCode: nullable(data.postal_code),
      city: nullable(data.city) ?? nullable(data.settlement),
    };
  });
}

/** Банки по БИК или названию — для расчётного счёта контрагента. */
export async function suggestBank(query: string, count?: number): Promise<BankSuggestion[]> {
  const payload = await ask('suggest/bank', { query, count: normalizedCount(count) });
  return suggestionsOf(payload).map((s) => {
    const data = (s.data ?? {}) as Record<string, unknown>;
    const address = (data.address ?? {}) as Record<string, unknown>;
    return {
      value: str(s.value),
      bic: str(data.bic),
      correspondentAccount: nullable(data.correspondent_account),
      address: nullable(address.value),
    };
  });
}

/** Full response for enrichment; suggestion lists intentionally stay small. */
export async function findPartyRaw(inn: string, kpp?: string): Promise<PartyRaw[]> {
  const normalizedKpp = kpp?.trim();
  return suggestionsOf(await ask('findById/party', {query:inn,count:20,...(normalizedKpp ? {kpp:normalizedKpp} : {branch_type:'MAIN'})}));
}
export async function suggestPartyRaw(query: string, locationKladr?: string): Promise<PartyRaw[]> {
  return suggestionsOf(await ask('suggest/party', {query:query.slice(0,300),count:20,branch_type:'MAIN',...(locationKladr ? {locations:[{kladr_id:locationKladr}]} : {})}));
}

export interface BankDetails {
  /** Наименование для платёжных документов: «ПАО СБЕРБАНК». */
  name: string;
  bic: string;
  correspondentAccount: string | null;
  /** Город банка из платёжных реквизитов («г. Москва»). */
  city: string | null;
  address: string | null;
  /** Статус банка у регулятора: ACTIVE, LIQUIDATING, LIQUIDATED; null — DaData не сообщила. */
  status: string | null;
}

/**
 * Банк по БИК — точное попадание (findById/bank), а не подсказки по подстроке:
 * suggest/bank на «044525225» вернул бы и банки, у которых эти цифры — часть
 * другого реквизита. null — банка с таким БИК в справочнике нет. Ключ тот же,
 * DADATA_API_KEY: findById входит в «Подсказки», секрет не нужен.
 */
export async function findBankByBic(bic: string): Promise<BankDetails | null> {
  const payload = await ask('findById/bank', { query: bic, count: 1 });
  const found = suggestionsOf(payload).find((s) => str((s.data as Record<string, unknown> | undefined)?.bic) === bic);
  if (!found) return null;
  const data = (found.data ?? {}) as Record<string, unknown>;
  const name = (data.name ?? {}) as Record<string, unknown>;
  const address = (data.address ?? {}) as Record<string, unknown>;
  const addressData = (address.data ?? {}) as Record<string, unknown>;
  const state = (data.state ?? {}) as Record<string, unknown>;
  return {
    name: str(name.payment) || str(found.value) || str(name.short),
    bic: str(data.bic),
    correspondentAccount: nullable(data.correspondent_account),
    city: nullable(data.payment_city) ?? nullable(addressData.city_with_type) ?? nullable(addressData.city),
    address: nullable(address.value) ?? nullable(address.unrestricted_value),
    status: nullable(state.status),
  };
}
