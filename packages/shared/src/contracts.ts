// Типовые договоры (NDA, партнёрский): виды, правила номера, сторона вендора и
// правило о недействующем контрагенте.
//
// Это единственное место, где записаны формат номера и реквизиты вендора «по
// умолчанию». Сервер по этим константам нумерует и заполняет шаблон, форма
// показывает те же подписи. Поменять формат номера, префикс или файл шаблона —
// правка здесь, а не в трёх модулях.

import { dateFieldDay } from './date-fields.js';
import { i18n, t, type Locale } from './i18n/core.js';
import { zonedParts } from './timezone.js';

/** Ключ вида типового договора: он же ключ шаблона и счётчика номеров. */
export type ContractKindKey = 'partner' | 'nda';

export interface ContractKindDef {
  readonly key: ContractKindKey;
  /** Короткая подпись в форме и реестре. */
  readonly label: string;
  /** Значение поля «Вид договора» карточки (список поля `kind`, миграция 0287). */
  readonly kindValue: string;
  /** Начало названия карточки: «Партнёрский договор — ООО «Ромашка»». */
  readonly titlePrefix: string;
  /**
   * Правило номера на языке шаблонов договоров (templates/numbering.ts):
   * {seq:2} — порядковый, {mm} — месяц, {yy} — год. Порядковый номер сквозной
   * в пределах года и вида: месяц в номере — дата регистрации, счёт он не
   * сбрасывает (по образцам: 01 — июнь 2026, 02/07-26/РФ — июль 2026).
   */
  readonly numberRule: string;
  /** Файл шаблона в каталоге шаблонов (apps/api/templates/contracts). */
  readonly templateFile: string;
  /** Название шаблона в «Настройки → Шаблоны документов». */
  readonly templateName: string;
  /**
   * Шаблон — заглушка: утверждённого текста нет. Форма и ответ сервера
   * предупреждают, что документ нельзя отправлять контрагенту как есть.
   */
  readonly stub: boolean;
}

export const CONTRACT_KINDS: Readonly<Record<ContractKindKey, ContractKindDef>> = Object.freeze({
  partner: {
    key: 'partner',
    label: i18n('Партнёрский договор'),
    kindValue: 'Партнёрский договор',
    titlePrefix: i18n('Партнёрский договор'),
    numberRule: '{seq:2}/{mm}-{yy}/РФ',
    templateFile: 'partner.docx',
    templateName: i18n('Партнёрский договор'),
    stub: false,
  },
  nda: {
    key: 'nda',
    label: 'NDA',
    kindValue: 'NDA',
    titlePrefix: 'NDA',
    // Формат: «01-06/2026» (порядковый, месяц, год). Своя последовательность
    // в пределах года, не пересекается с партнёрскими договорами
    // и по счёту, и по виду номера («03/11-26/РФ»).
    numberRule: '{seq:2}-{mm}/{yyyy}',
    templateFile: 'nda.docx',
    templateName: i18n('Соглашение о неразглашении (NDA)'),
    stub: false,
  },
});

export const CONTRACT_KIND_KEYS = Object.keys(CONTRACT_KINDS) as ContractKindKey[];

export function contractKindOf(key: string | null | undefined): ContractKindDef | null {
  return key && Object.hasOwn(CONTRACT_KINDS, key) ? CONTRACT_KINDS[key as ContractKindKey] : null;
}

/** Локализованная подпись вида типового договора. */
export function contractKindLabel(key: ContractKindKey, locale?: Locale): string {
  return t(CONTRACT_KINDS[key].label, undefined, locale);
}

/** Локализованное название шаблона типового договора. */
export function contractTemplateName(key: ContractKindKey, locale?: Locale): string {
  return t(CONTRACT_KINDS[key].templateName, undefined, locale);
}

/** Предупреждение о шаблоне-заглушке — одно для формы, ответа сервера и MCP. */
export const CONTRACT_STUB_WARNING = i18n(
  'Шаблон этого договора — заглушка: утверждённого текста пока нет. Не отправляйте документ контрагенту, пока шаблон не заменят настоящим.',
);

export function contractStubWarning(locale?: Locale): string {
  return t(CONTRACT_STUB_WARNING, undefined, locale);
}

export interface ContractVendorDefaults {
  readonly title: string;
  readonly city: string;
  readonly data: Readonly<Record<string, string>>;
}

const DEFAULT_CONTRACT_VENDOR: ContractVendorDefaults = Object.freeze({
  title: 'ООО «Организация»',
  city: 'Москва',
  data: Object.freeze({
    legal_name: 'Общество с ограниченной ответственностью «Организация»',
    inn: '0000000000',
    kpp: '000000000',
    ogrn: '0000000000000',
    legal_address: '000000, г. Москва, ул. Примерная, д. 1',
    bank_account: '4070 2810 0000 0000 0000',
    bank_name: 'АО «БАНК»',
    bank_corr: '3010 1810 0000 0000 0000',
    bank_bik: '040000000',
    ceo: 'Иванов Иван Иванович',
    ceo_post: 'Генеральный директор',
    signer: 'Генерального директора Иванова Ивана Ивановича, действующего на основании Устава',
  }),
});

function readContractEnv(name: string): string | undefined {
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  const raw = proc?.env?.[name];
  return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined;
}

/**
 * Сторона вендора по умолчанию: нейтральные реквизиты или переопределение через
 * переменную окружения CONTRACT_VENDOR_JSON (JSON `{ title, city, data }`).
 * Действует, пока в «Настройки → Шаблоны документов → Наша сторона» не выбрана
 * карточка вашей организации.
 */
export function resolveContractVendorDefaults(
  rawJson: string | undefined = readContractEnv('CONTRACT_VENDOR_JSON'),
): ContractVendorDefaults {
  if (!rawJson) return DEFAULT_CONTRACT_VENDOR;
  try {
    const parsed = JSON.parse(rawJson) as { title?: unknown; city?: unknown; data?: Record<string, unknown> };
    if (!parsed || typeof parsed !== 'object') return DEFAULT_CONTRACT_VENDOR;
    const mergedData: Record<string, string> = { ...DEFAULT_CONTRACT_VENDOR.data };
    if (parsed.data && typeof parsed.data === 'object') {
      for (const [k, v] of Object.entries(parsed.data)) {
        if (typeof v === 'string') mergedData[k] = v;
      }
    }
    return Object.freeze({
      title: typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title.trim() : DEFAULT_CONTRACT_VENDOR.title,
      city: typeof parsed.city === 'string' && parsed.city.trim() ? parsed.city.trim() : DEFAULT_CONTRACT_VENDOR.city,
      data: Object.freeze(mergedData),
    });
  } catch {
    return DEFAULT_CONTRACT_VENDOR;
  }
}

export const CONTRACT_VENDOR_DEFAULTS: ContractVendorDefaults = resolveContractVendorDefaults();

/** Статус организации в ЕГРЮЛ, как его отдаёт DaData (data.state.status). */
export type PartyStateCode = 'ACTIVE' | 'LIQUIDATING' | 'LIQUIDATED' | 'BANKRUPT' | 'REORGANIZING';

export const PARTY_STATE_LABELS: Readonly<Record<PartyStateCode, string>> = Object.freeze({
  ACTIVE: i18n('Действующая'),
  LIQUIDATING: i18n('Ликвидируется'),
  LIQUIDATED: i18n('Ликвидирована'),
  BANKRUPT: i18n('Банкротство'),
  REORGANIZING: i18n('Реорганизуется'),
});

export function partyStateLabel(code: PartyStateCode, locale?: Locale): string {
  return t(PARTY_STATE_LABELS[code], undefined, locale);
}

export function partyStateCode(raw: unknown): PartyStateCode | null {
  return typeof raw === 'string' && Object.hasOwn(PARTY_STATE_LABELS, raw) ? raw as PartyStateCode : null;
}

/**
 * Можно ли заключать договор с организацией в этом статусе:
 * ok — действующая; confirm — нужна явная отметка «понимаю, продолжить»;
 * block — договор не создаётся вовсе.
 */
export type PartyStateLevel = 'ok' | 'confirm' | 'block';

export interface PartyStatePolicy {
  readonly level: PartyStateLevel;
  /** Предупреждение для человека; у действующей организации — null. */
  readonly message: string | null;
}

/**
 * Правило одно для формы, HTTP и MCP.
 *
 * Ликвидированная организация прекратила существование: подписать договор с
 * ней некому, сделка ничтожна — блокируем без возможности подтвердить.
 * «Ликвидируется», «Банкротство» и «Реорганизуется» — организация ещё есть, и
 * договор с ней бывает нужен (правопреемник, конкурсный управляющий), поэтому
 * не запрещаем, а требуем явного подтверждения. Статус, которого DaData не
 * вернула, — тоже подтверждение: «не знаем» не значит «действует».
 */
export function partyStatePolicy(code: PartyStateCode | null): PartyStatePolicy {
  if (code === 'ACTIVE') return { level: 'ok', message: null };
  if (code === 'LIQUIDATED') {
    return { level: 'block', message: t('Организация ликвидирована по данным ЕГРЮЛ — договор с ней создать нельзя.') };
  }
  if (code === 'LIQUIDATING') {
    return { level: 'confirm', message: t('Организация в процессе ликвидации по данным ЕГРЮЛ. Договор создаётся только с подтверждением.') };
  }
  if (code === 'BANKRUPT') {
    return { level: 'confirm', message: t('Организация в процедуре банкротства по данным ЕГРЮЛ. Договор создаётся только с подтверждением.') };
  }
  if (code === 'REORGANIZING') {
    return { level: 'confirm', message: t('Организация в процессе реорганизации по данным ЕГРЮЛ. Договор создаётся только с подтверждением.') };
  }
  return { level: 'confirm', message: t('Статус организации в ЕГРЮЛ не определён. Договор создаётся только с подтверждением.') };
}

/** Организация по ИНН из ЕГРЮЛ — то, что форма подставляет в договор. */
export interface ContractPartyLookup {
  shortName: string;
  fullName: string;
  inn: string;
  kpp: string;
  ogrn: string;
  address: string;
  /** Руководитель в именительном падеже; у ИП — null. */
  ceoName: string | null;
  ceoPost: string | null;
  /** «В лице кого» в родительном падеже — подсказка, падеж проверяет человек. */
  signerSuggestion: string | null;
  kind: 'legal' | 'individual' | null;
  /** Головная организация или филиал (у одного ИНН бывает несколько КПП). */
  branch: 'main' | 'branch' | null;
  state: PartyStateCode | null;
  stateLabel: string;
  /** Действует ли организация: false — явное предупреждение в форме и ответе. */
  active: boolean;
  policy: PartyStatePolicy;
}

/** Банк по БИК из справочника Банка России (DaData findById/bank). */
export interface ContractBankLookup {
  name: string;
  bic: string;
  correspondentAccount: string | null;
  city: string | null;
  address: string | null;
  /** Банк с отозванной лицензией или ликвидированный — предупреждение в форме. */
  active: boolean;
}

/** Лицо с доступом к конфиденциальной информации (п. 3 NDA): ФИО и email. */
export interface ContractAccessPerson { name: string; email: string }

/** Как лица стоят в карточке договора: по одному в строке, «ФИО email». */
export function accessPersonsText(persons: readonly ContractAccessPerson[]): string {
  return persons.map((p) => `${p.name.trim()} ${p.email.trim()}`).join('\n');
}

export interface ContractCreateRequest {
  kind: ContractKindKey;
  /** ИНН контрагента; не нужен, если указана карточка контрагента с ИНН. */
  inn?: string;
  kpp?: string;
  counterpartyId?: number;
  dealId?: number;
  /** Дата договора YYYY-MM-DD; по умолчанию — сегодня в поясе организации. */
  docDate?: string;
  /** Срок действия договора YYYY-MM-DD — поле «Окончание» карточки; в шаблоне {{contract.end_date_text}}. */
  validUntil?: string;
  /** «В лице кого» в родительном падеже — в преамбулу договора. */
  signer?: string;
  /** NDA, п. 3: лица Стороны 2 с доступом к конфиденциальной информации. Обязательно для NDA, у партнёрского договора не принимается. */
  accessPersons?: ContractAccessPerson[];
  /** NDA, п. 6: номер партнёрского соглашения, срок которого задаёт срок обязательств. Вместе с relatedDate; без них — последний партнёрский договор контрагента из реестра. */
  relatedNumber?: string;
  /** NDA, п. 6: дата партнёрского соглашения YYYY-MM-DD. */
  relatedDate?: string;
  bankBik?: string;
  bankAccount?: string;
  /** Продолжить с организацией, которая ликвидируется, банкротится или реорганизуется. */
  confirmInactive?: boolean;
  /** Продолжить без проверки по ЕГРЮЛ (DaData не настроена или недоступна). */
  confirmUnverified?: boolean;
}

/**
 * Редакция шаблона, по которой сформирован договор: версия шаблона из движка
 * шаблонов документов и sha256 её файла. По ней через год видно, из какого
 * текста partner.docx / nda.docx получился договор.
 */
export interface ContractTemplateRevision {
  templateId: number | null;
  /** id версии шаблона (document_template_versions); null, если версию позже удалили. */
  versionId: number | null;
  /** Номер версии шаблона: 1, 2, 3… */
  version: number;
  /** sha256 файла шаблона этой версии. */
  sha256: string;
  /** Номер редакции договора (ред. 1, 2…) — каждое «Сформировать» даёт новую. */
  edition: number;
  /** sha256 сформированного .docx. */
  documentSha256: string | null;
  /** Когда сформирован, ISO. */
  generatedAt: string;
}

export interface ContractCreateResult {
  contract: { id: number; title: string; number: string | null; kind: ContractKindKey; statusName: string | null };
  counterparty: { id: number; title: string; created: boolean };
  /** null — документ не сформирован: не хватает полей (missing). */
  document: { documentId: number; attachmentId: number; filename: string; downloadUrl: string;
    /** Редакция шаблона, по которой сформирован документ (она же записана в реестр); null — в реестр записать не удалось. */
    template: ContractTemplateRevision | null } | null;
  /** Чего не хватило для формирования и где это заполнить. */
  missing: string[];
  /** Предупреждения: статус организации, заглушка шаблона, пустые банковские реквизиты. */
  warnings: string[];
  party: { state: PartyStateCode | null; stateLabel: string; active: boolean; verified: boolean };
}

/** Строка реестра договоров. */
export interface ContractRegisterRow {
  id: number;
  kind: ContractKindKey;
  kindLabel: string;
  number: string;
  docDate: string;
  /** Карточка договора. Для архивного номера и удалённой карточки возвращается null. */
  recordId: number | null;
  title: string | null;
  party: { id: number | null; title: string | null; inn: string | null };
  deal: { id: number; title: string } | null;
  /** Все доступные сделки, включая основную. */
  deals?: Array<{ id: number; title: string }>;
  /** Статус карточки; у исторической записи — ключ `historical`, у записи с удалённой карточкой — `no_card`. */
  statusKey: string;
  statusName: string;
  statusColor: string | null;
  historical: boolean;
  /** Последняя сформированная редакция — для кнопки «Скачать». */
  attachmentId: number | null;
  /** Редакция шаблона последнего формирования; null — договор ещё не формировался (или внесён из архива). */
  template: ContractTemplateRevision | null;
  /** Все формирования по порядку, от первого к последнему: новая версия шаблона не стирает прежнюю запись. */
  templateHistory: ContractTemplateRevision[];
  createdAt: string;
}

export interface ContractRegisterStatus { key: string; name: string }

export interface ContractRegisterPage {
  rows: ContractRegisterRow[];
  total: number;
  /** Статусы для фильтра: статусы типа «Договор» и «исторический». */
  statuses: ContractRegisterStatus[];
}

/** Статус исторической записи реестра: договор подписан до появления реестра. */
export const HISTORICAL_STATUS: ContractRegisterStatus = Object.freeze({
  key: 'historical',
  name: i18n('Подписан (внесён из архива)'),
});

/**
 * Карточку договора удалили, а номер остался: в реестре он занят навсегда.
 * В фильтр статусов не входит — это не состояние договора, а след.
 */
export const NO_CARD_STATUS: ContractRegisterStatus = Object.freeze({
  key: 'no_card',
  name: i18n('Карточка удалена'),
});

export function contractRegisterStatusName(status: ContractRegisterStatus, locale?: Locale): string {
  return t(status.name, undefined, locale);
}

/** Что форма показывает до ввода ИНН. */
export interface ContractKindInfo {
  key: ContractKindKey;
  label: string;
  /** Каким будет следующий номер на сегодня (счётчик не трогает). */
  nextNumber: string;
  stub: boolean;
}

export interface ContractFormInfo {
  kinds: ContractKindInfo[];
  /** DaData настроена: без неё ИНН и БИК не проверяются. */
  dadata: boolean;
  canCreate: boolean;
}

/** Моменты start_at/due_at сравниваются в поясе компании, а поля карточки уже содержат день. */
export function contractDayAt(value: unknown, timezone: string): string | null {
  if (!(value instanceof Date) && (typeof value !== 'string' || !dateFieldDay(value))) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const p = zonedParts(date, timezone);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

export type ContractDateReview = 'invalid' | 'conflict' | 'reversed';

/** В старых карточках после календарного дня бывает время. Не сдвигаем день поля по смещению. */
function contractFieldDay(raw: unknown) {
  if (raw instanceof Date) return Number.isFinite(raw.getTime()) ? raw.toISOString().slice(0, 10) : null;
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}(T|$)/.test(raw) || !dateFieldDay(raw)) return null;
  return raw.slice(0, 10);
}

/** Сохраняем позднейший срок для SLA. Автоматическая смена статуса требует согласованных дат. */
export function contractDates(data: Record<string, unknown>, dueAt: unknown, startAt: unknown, timezone: string) {
  const fieldEnd = contractFieldDay(data.end);
  const fieldStart = contractFieldDay(data.start);
  const due = contractDayAt(dueAt, timezone);
  const from = contractDayAt(startAt, timezone);
  const end = fieldEnd && due ? (fieldEnd > due ? fieldEnd : due) : fieldEnd ?? due;
  const start = fieldStart ?? from;
  const invalid = (raw: unknown, day: string | null) =>
    raw != null && !(typeof raw === 'string' && !raw.trim()) && !day;
  let review: ContractDateReview | null = null;
  if (invalid(data.start, fieldStart) || invalid(data.end, fieldEnd) || invalid(startAt, from) || invalid(dueAt, due)) {
    review = 'invalid';
  } else if (fieldEnd && due && fieldEnd !== due) {
    review = 'conflict';
  } else if (start && end && start > end) {
    review = 'reversed';
  }
  return { start, end, review };
}
