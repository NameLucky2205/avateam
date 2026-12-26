/**
 * Чистые расчёты Документооборота: город и регион из адреса, план суммы,
 * разнесение поступлений по счетам. Без базы — чтобы проверялись тестами.
 */
import { MONEY_DEFAULT_MAX } from '@avateam/shared';

export interface PlaceSource {
  /** Город и регион из ответа DaData, если карточку сверяли. */
  dadataCity?: string | null;
  dadataSettlement?: string | null;
  dadataRegion?: string | null;
  /** Адрес текстом: фактический, затем из исходной базы, затем почтовый. */
  address?: string | null;
}

/** «Респ Саха /Якутия/» читается как «Якутия»: так регион называют люди. */
function regionLabel(raw: string): string {
  const text = raw.trim().replace(/\s+/g, ' ');
  const slashed = /\/([^/]+)\//.exec(text);
  if (slashed) return slashed[1]!.trim();
  const bracketed = /\(([^)]+)\)/.exec(text);
  if (bracketed && /^Респ/i.test(text)) return bracketed[1]!.trim();
  return text.replace(/^(Респ|Республика)\s+/i, '').replace(/\s+обл$/i, ' обл.');
}

/** Координаты адреса из DaData приходят строками; пустые и мусорные — не точка на карте. */
export function partyGeo(lat: unknown, lon: unknown): { lat: number; lon: number } | null {
  const y = typeof lat === 'string' && lat.trim() ? Number(lat) : NaN;
  const x = typeof lon === 'string' && lon.trim() ? Number(lon) : NaN;
  if (!Number.isFinite(y) || !Number.isFinite(x) || Math.abs(y) > 90 || Math.abs(x) > 180 || (y === 0 && x === 0)) return null;
  return { lat: y, lon: x };
}

const FEDERAL_CITIES = ['Москва', 'Санкт-Петербург', 'Севастополь'];

export function partyPlace(source: PlaceSource): { city: string | null; region: string | null } {
  let city = source.dadataCity?.trim() || source.dadataSettlement?.trim() || null;
  let region = source.dadataRegion?.trim() ? regionLabel(source.dadataRegion) : null;
  const address = source.address?.replace(/\s+/g, ' ').trim();
  if (address && (!city || !region)) {
    const parts = address.split(',').map(part => part.trim()).filter(Boolean);
    if (!city) {
      for (const part of parts) {
        const match = /^(?:г\.?|город)\s*([А-ЯЁ][А-ЯЁа-яё-]*(?:\s[А-ЯЁ][а-яё-]+)?)$/u.exec(part)
          ?? /^([А-ЯЁ][а-яё-]+(?:-[А-ЯЁ][а-яё-]+)?)\s+г\.?$/u.exec(part);
        if (match) { city = match[1]!; break; }
      }
    }
    if (!region) {
      const part = parts.find(item => /(^Респ|Республика|\sкрай$|\sобл\.?$|область$|автономн|\sАО$)/i.test(item));
      if (part) region = regionLabel(part);
    }
  }
  if (!region && city && FEDERAL_CITIES.includes(city)) region = city;
  return { city, region };
}

/**
 * Число в поле «Сумма» карточки: неотрицательное число до триллиона рублей
 * (MONEY_DEFAULT_MAX, GitLab #92) или строка из цифр с точкой. Остальное — не
 * сумма: старые тестовые сделки с минусом (жучок №144) и 16-значными опечатками
 * (1 234 567 890 123 456 ₽ → «2 469 135,84 млрд ₽») в план и итоги не идут.
 */
function fieldMoney(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 && value <= MONEY_DEFAULT_MAX ? value : null;
  }
  if (typeof value !== 'string' || !/^[0-9]+(\.[0-9]+)?$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed <= MONEY_DEFAULT_MAX ? parsed : null;
}

/**
 * План суммы карточки: сумма из условий сделки, а если её не задавали — поле
 * «Сумма» самой карточки. Условий на боевом нет ни у одной карточки, так что
 * план почти всегда из поля. Один расчёт для входного экрана, окна сделки и
 * договора Word: окно брало только условия, показывало «из —», а «Не
 * выставлено» и «Выставить счёт» в нём не появлялись.
 * fieldValue — значение поля, которое роль вправе видеть; скрытое передают как null.
 */
export function planAmount(termsAmount: number | null, fieldValue: unknown): { amount: number | null; fromField: boolean } {
  if (termsAmount != null) return { amount: termsAmount, fromField: false };
  const amount = fieldMoney(fieldValue);
  return { amount, fromField: amount != null };
}

export interface AllocInvoice {
  id: number;
  contractKey: string | null;
  amount: number | null;
  /** Оплачено строками поступлений, где 1С указала именно этот счёт. */
  explicitPaid: number | null;
  currency: string | null;
  dueAt: string | null;
  issuedAt: string | null;
}
/**
 * Поступления 1С по договору. linked — строки, которые 1С сама отнесла к
 * существующему счёту (ссылка в расшифровке платежа): эти деньги уже лежат в
 * оплате того счёта, даже если он из другого договора. currencies — валюты
 * остальных строк: только они и разносятся по счетам договора.
 */
export interface ContractPayments { total: number; linked: number; currencies: string[] }

/**
 * Сколько оплачено по каждому счёту. 1С связывает поступление со счётом не
 * всегда: часто в строке указан только договор. Такие деньги разносим по
 * неоплаченным счетам того же договора от самого раннего срока — иначе счёт,
 * оплаченный «по договору», висел бы в просрочке.
 * Сумма неизвестна или валюты расходятся — оставляем только явную оплату.
 */
export function allocatePayments(invoices: AllocInvoice[], payments: Map<string, ContractPayments>): Map<number, number | null> {
  const result = new Map<number, number | null>();
  const byContract = new Map<string, AllocInvoice[]>();
  for (const invoice of invoices) {
    const explicit = invoice.amount == null ? invoice.explicitPaid : Math.min(invoice.explicitPaid ?? 0, invoice.amount);
    result.set(invoice.id, explicit ?? (invoice.amount == null ? null : 0));
    if (invoice.contractKey) byContract.set(invoice.contractKey, [...(byContract.get(invoice.contractKey) ?? []), invoice]);
  }
  for (const [key, list] of byContract) {
    const received = payments.get(key);
    // По счетам договора разносятся только деньги, которые 1С ни к какому счёту
    // не отнесла. Раньше из всех поступлений вычитали явные оплаты счетов этого
    // же договора, и строка со ссылкой на счёт чужого договора гасила два счёта:
    // тот, на который ссылается, и ещё раз здесь (на боевом 156 строк на 16,99 млн ₽).
    let pool = received ? received.total - received.linked : 0;
    if (!received || pool <= 0) continue;
    const currency = list[0]!.currency;
    if (!currency || list.some(item => item.currency !== currency || item.amount == null)
      || received.currencies.some(item => item !== currency)) continue;
    const order = [...list].sort((a, b) => String(a.dueAt ?? a.issuedAt ?? '9999').localeCompare(String(b.dueAt ?? b.issuedAt ?? '9999')) || a.id - b.id);
    for (const invoice of order) {
      if (pool <= 0) break;
      const paid = result.get(invoice.id) ?? 0;
      const take = Math.min(pool, Math.max(0, invoice.amount! - paid));
      result.set(invoice.id, Math.round((paid + take) * 100) / 100);
      pool -= take;
    }
  }
  return result;
}

/**
 * Получено по карточке — сумма разнесённой по её счетам оплаты, та же, что в
 * панели «Деньги» и в долге (M1, аудит 16.10.2026). Было: шапка окна и полоса
 * входного экрана брали все поступления по договору (record_id платежа), а
 * панель — разнесённую оплату счетов, и в одном окне стояли три разные суммы.
 * Поступления сверх разнесённого (аванс, оплата без счёта) — отдельно, unallocated.
 * paidByInvoices — оплата каждого счёта карточки (null — неизвестна); received —
 * сумма строк поступлений, null — поступлений нет. comparable — валюты совпадают.
 * Оплата архивных счетов уменьшает только неразнесённый остаток. Если её
 * нельзя выразить в валюте карточки, остаток неизвестен.
 */
export function receivedMoney(paidByInvoices: Array<number | null>, received: number | null, comparable: boolean,
  archivedPaid: number | null = 0): { paid: number | null; unallocated: number | null } {
  if (!comparable) return { paid: null, unallocated: null };
  const paid = paidByInvoices.length ? Math.round(paidByInvoices.reduce<number>((sum, item) => sum + (item ?? 0), 0) * 100) / 100 : null;
  const unallocated = received == null || archivedPaid == null ? null
    : Math.max(0, Math.round((received - (paid ?? 0) - archivedPaid) * 100) / 100);
  return { paid, unallocated };
}
