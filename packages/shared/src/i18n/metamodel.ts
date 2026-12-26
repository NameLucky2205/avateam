// Bidirectional system metamodel localization (object types, statuses, fields,
// field sets, seeded list option values, RBAC role presets, sections, teams).
//
// Safety rule: localizeSystemName() translates ONLY when the stored DB name
// equals either the canonical Russian or canonical English default. If an admin
// customized a label (e.g. renamed "Сделка" to "Заказ клиента"), it is left
// completely untouched.

import { getLocale, type Locale } from './core.js';

export interface BilingualLabel {
  readonly ru: string;
  readonly en: string;
}

export function localizeSystemName(
  entry: BilingualLabel | undefined,
  dbName: string,
  locale: Locale = getLocale(),
): string {
  if (!entry) return dbName;
  const trimmed = dbName.trim();
  if (trimmed === entry.ru || trimmed === entry.en) return entry[locale];
  return dbName;
}

/** Canonical object types (keyed by object_types.key). */
export const SYSTEM_OBJECT_TYPES: Readonly<Record<string, BilingualLabel>> = {
  task: { ru: 'Задача', en: 'Task' },
  meeting: { ru: 'Встреча', en: 'Meeting' },
  lead: { ru: 'Лид', en: 'Lead' },
  deal: { ru: 'Сделка', en: 'Deal' },
  contract: { ru: 'Договор', en: 'Contract' },
  contact: { ru: 'Контакт', en: 'Contact' },
  counterparty: { ru: 'Контрагент', en: 'Company' },
  project: { ru: 'Проект', en: 'Project' },
  goal: { ru: 'Цель', en: 'Goal' },
  ticket: { ru: 'Обращение', en: 'Ticket' },
  dev_task: { ru: 'Задача разработки', en: 'Dev Task' },
};

/** Canonical status set names (by canonical Russian/English pair). */
export const SYSTEM_STATUS_SETS: readonly BilingualLabel[] = [
  { ru: 'Базовый процесс задачи', en: 'Default Task Workflow' },
  { ru: 'Воронка продаж', en: 'Sales Pipeline' },
  { ru: 'Регистрация договоров', en: 'Contract Lifecycle' },
  { ru: 'Статусы проекта', en: 'Project Statuses' },
  { ru: 'Обращения', en: 'Support Tickets' },
];

/** Canonical statuses keyed by `${objectTypeKey}:${statusKey}` (primary) or `${statusKey}` (fallback). */
export const SYSTEM_STATUSES: Readonly<Record<string, BilingualLabel>> = {
  // Task
  'task:new': { ru: 'Новая', en: 'New' },
  'task:in_progress': { ru: 'В работе', en: 'In Progress' },
  'task:review': { ru: 'На проверке', en: 'In Review' },
  'task:done': { ru: 'Выполнена', en: 'Done' },
  'task:cancelled': { ru: 'Отменена', en: 'Cancelled' },
  // Deal
  'deal:new': { ru: 'Новая', en: 'New' },
  'deal:processing': { ru: 'Обработка', en: 'Qualification' },
  'deal:offer': { ru: 'Коммерческое предложение', en: 'Proposal' },
  'deal:demo': { ru: 'Демонстрация платформы', en: 'Platform Demo' },
  'deal:won': { ru: 'Успешно', en: 'Won' },
  'deal:lost': { ru: 'Неуспешно', en: 'Lost' },
  // Contract
  'contract:draft': { ru: 'Черновик', en: 'Draft' },
  'contract:creating': { ru: 'Создание договора', en: 'Drafting' },
  'contract:signing': { ru: 'Передан на подписание', en: 'Pending Signature' },
  'contract:tzi': { ru: 'ТЗИ', en: 'Security Review' },
  'contract:uc': { ru: 'УЦ', en: 'Legal / CA' },
  'contract:active': { ru: 'Действующий', en: 'Active' },
  'contract:expired': { ru: 'Истёк', en: 'Expired' },
  'contract:finished': { ru: 'Завершён', en: 'Completed' },
  // Project
  'project:active': { ru: 'Активен', en: 'Active' },
  'project:paused': { ru: 'На паузе', en: 'Paused' },
  'project:done': { ru: 'Завершён', en: 'Completed' },
  'project:archived': { ru: 'Архив', en: 'Archived' },
  // Ticket
  'ticket:new': { ru: 'Новое', en: 'New' },
  'ticket:in_progress': { ru: 'В работе', en: 'In Progress' },
  'ticket:waiting': { ru: 'Ждёт клиента', en: 'Waiting on Customer' },
  'ticket:resolved': { ru: 'Решено', en: 'Resolved' },
  'ticket:closed': { ru: 'Закрыто', en: 'Closed' },
  // Generic fallbacks by status key alone
  new: { ru: 'Новая', en: 'New' },
  in_progress: { ru: 'В работе', en: 'In Progress' },
  review: { ru: 'На проверке', en: 'In Review' },
  done: { ru: 'Выполнена', en: 'Done' },
  cancelled: { ru: 'Отменена', en: 'Cancelled' },
  processing: { ru: 'Обработка', en: 'Qualification' },
  offer: { ru: 'Коммерческое предложение', en: 'Proposal' },
  demo: { ru: 'Демонстрация платформы', en: 'Platform Demo' },
  won: { ru: 'Успешно', en: 'Won' },
  lost: { ru: 'Неуспешно', en: 'Lost' },
  draft: { ru: 'Черновик', en: 'Draft' },
  creating: { ru: 'Создание договора', en: 'Drafting' },
  signing: { ru: 'Передан на подписание', en: 'Pending Signature' },
  tzi: { ru: 'ТЗИ', en: 'Security Review' },
  uc: { ru: 'УЦ', en: 'Legal / CA' },
  active: { ru: 'Действующий', en: 'Active' },
  paused: { ru: 'На паузе', en: 'Paused' },
  expired: { ru: 'Истёк', en: 'Expired' },
  finished: { ru: 'Завершён', en: 'Completed' },
  archived: { ru: 'Архив', en: 'Archived' },
  waiting: { ru: 'Ждёт клиента', en: 'Waiting on Customer' },
  resolved: { ru: 'Решено', en: 'Resolved' },
  closed: { ru: 'Закрыто', en: 'Closed' },
};

/** Canonical field labels keyed by `${objectTypeKey}:${fieldKey}` or `${fieldKey}`. */
export const SYSTEM_FIELDS: Readonly<Record<string, BilingualLabel>> = {
  // Meeting
  'meeting:location': { ru: 'Место или ссылка', en: 'Location or Link' },
  'meeting:all_day': { ru: 'Весь день', en: 'All Day' },
  // Lead
  'lead:source': { ru: 'Источник', en: 'Source' },
  'lead:email': { ru: 'Email', en: 'Email' },
  'lead:phone': { ru: 'Телефон', en: 'Phone' },
  // Deal
  'deal:amount': { ru: 'Сумма сделки', en: 'Deal Amount' },
  'deal:subject': { ru: 'Предмет договора', en: 'Scope / Subject' },
  'deal:end': { ru: 'Окончание действия', en: 'Expiration Date' },
  'deal:probability': { ru: 'Вероятность, %', en: 'Probability, %' },
  'deal:next_action': { ru: 'Следующее действие', en: 'Next Action' },
  'deal:next_contact_date': { ru: 'Дата следующего касания', en: 'Next Follow-up Date' },
  'deal:loss_reason': { ru: 'Причина проигрыша', en: 'Loss Reason' },
  'deal:stagnation_days': { ru: 'Проверять застой через, дней', en: 'Stagnation Alert, Days' },
  'deal:interest': { ru: 'Интерес', en: 'Interest' },
  'deal:source': { ru: 'Источник', en: 'Source' },
  'deal:closed_result': { ru: 'Сделка завершена', en: 'Deal Outcome' },
  // Contract
  'contract:number': { ru: '№ договора', en: 'Contract #' },
  'contract:kind': { ru: 'Вид договора', en: 'Contract Type' },
  'contract:subject': { ru: 'Предмет договора', en: 'Subject' },
  'contract:start': { ru: 'Начало действия', en: 'Effective Date' },
  'contract:end': { ru: 'Окончание действия', en: 'Expiration Date' },
  'contract:amount': { ru: 'Сумма договора', en: 'Contract Value' },
  'contract:monthly': { ru: 'Сумма ежемесячной оплаты', en: 'Monthly Recurring Amount' },
  'contract:has_original': { ru: 'Оригинал в наличии', en: 'Signed Original on File' },
  'contract:needs_renewal': { ru: 'Требует продления', en: 'Needs Renewal' },
  'contract:auto_lifecycle': { ru: 'Автоматически следить за сроком', en: 'Auto-Track Lifecycle' },
  'contract:payment_days': { ru: 'Срок оплаты счёта, рабочих дней', en: 'Payment Terms, Business Days' },
  // Contact
  'contact:phone': { ru: 'Телефон', en: 'Phone' },
  'contact:email': { ru: 'Email', en: 'Email' },
  'contact:position': { ru: 'Должность', en: 'Job Title' },
  'contact:group': { ru: 'Группа', en: 'Group' },
  // Counterparty
  'counterparty:phone': { ru: 'Телефон', en: 'Phone' },
  'counterparty:email': { ru: 'Email', en: 'Email' },
  'counterparty:kind': { ru: 'Вид', en: 'Entity Type' },
  'counterparty:inn': { ru: 'ИНН', en: 'Tax ID (INN)' },
  'counterparty:kpp': { ru: 'КПП', en: 'Tax Code (KPP)' },
  'counterparty:ogrn': { ru: 'ОГРН / ОГРНИП', en: 'Registration # (OGRN)' },
  'counterparty:legal_name': { ru: 'Полное наименование', en: 'Full Legal Name' },
  'counterparty:legal_address': { ru: 'Юридический адрес', en: 'Registered Address' },
  'counterparty:ceo': { ru: 'Руководитель', en: 'Executive / CEO' },
  'counterparty:ceo_post': { ru: 'Должность руководителя', en: 'Executive Title' },
  'counterparty:signer': { ru: 'Подписант (в лице кого)', en: 'Authorized Signatory' },
  'counterparty:party_status': { ru: 'Статус в ЕГРЮЛ', en: 'Registry Status' },
  'counterparty:bank_bik': { ru: 'БИК банка', en: 'Bank Routing / BIC' },
  'counterparty:bank_name': { ru: 'Банк', en: 'Bank Name' },
  'counterparty:bank_account': { ru: 'Расчётный счёт', en: 'Bank Account #' },
  'counterparty:bank_corr': { ru: 'Корр. счёт', en: 'Correspondent Account' },
  // Ticket
  'ticket:channel': { ru: 'Канал', en: 'Channel' },
  'ticket:slaLevel': { ru: 'Уровень SLA', en: 'SLA Tier' },
  'ticket:support_line': { ru: 'Линия поддержки', en: 'Support Tier' },
  // Generic fallbacks
  phone: { ru: 'Телефон', en: 'Phone' },
  email: { ru: 'Email', en: 'Email' },
  position: { ru: 'Должность', en: 'Job Title' },
  source: { ru: 'Источник', en: 'Source' },
  amount: { ru: 'Сумма', en: 'Amount' },
  subject: { ru: 'Предмет', en: 'Subject' },
  channel: { ru: 'Канал', en: 'Channel' },
};

/** Canonical field group / set names. */
export const SYSTEM_FIELD_SETS: readonly BilingualLabel[] = [
  { ru: 'Общий', en: 'General' },
  { ru: 'Реквизиты', en: 'Company Details' },
  { ru: 'Обращение', en: 'Ticket' },
  { ru: 'Основное', en: 'General' },
];

/** Canonical seeded list option values & labels (display-only translation; raw value preserved). */
export const SYSTEM_LIST_VALUES: readonly BilingualLabel[] = [
  // Deal sources
  { ru: 'Вручную', en: 'Manual' },
  { ru: 'Сайт', en: 'Website' },
  { ru: 'Звонок', en: 'Phone Call' },
  { ru: 'Письмо', en: 'Email' },
  { ru: 'Реклама', en: 'Advertising' },
  { ru: 'Рекомендация', en: 'Referral' },
  // Deal closed_result
  { ru: 'Не завершена', en: 'Open' },
  { ru: 'Успешно', en: 'Won' },
  { ru: 'Неуспешно', en: 'Lost' },
  // Contract kinds
  { ru: 'Поставка', en: 'Supply' },
  { ru: 'Услуги', en: 'Services' },
  { ru: 'Лицензия', en: 'License' },
  { ru: 'Сопровождение', en: 'Maintenance & Support' },
  { ru: 'Партнёрский договор', en: 'Partnership Agreement' },
  // Contact groups
  { ru: 'Клиент', en: 'Customer' },
  { ru: 'Партнёр', en: 'Partner' },
  { ru: 'Поставщик', en: 'Vendor' },
  { ru: 'Лид', en: 'Lead' },
  // Counterparty kinds
  { ru: 'Компания', en: 'Company' },
  { ru: 'ИП', en: 'Sole Proprietor' },
  // Registry status
  { ru: 'Действующая', en: 'Active' },
  { ru: 'Ликвидируется', en: 'In Liquidation' },
  { ru: 'Ликвидирована', en: 'Liquidated' },
  { ru: 'Банкротство', en: 'Bankrupt' },
  { ru: 'Реорганизуется', en: 'Reorganizing' },
  // Ticket channels & SLA & support lines
  { ru: 'Внутренний', en: 'Internal' },
  { ru: 'Приоритетный', en: 'Priority' },
  { ru: 'Стандартный', en: 'Standard' },
  { ru: 'Базовый', en: 'Basic' },
  { ru: '1-я линия', en: 'Tier 1' },
  { ru: '2-я линия', en: 'Tier 2' },
];

/** Canonical RBAC preset role names (keyed by permission_roles.key). */
export const SYSTEM_PERMISSION_ROLES: Readonly<Record<string, BilingualLabel>> = {
  'dev-role': { ru: 'Разработчик', en: 'Developer' },
  'support-l1': { ru: 'Техподдержка · 1-я линия', en: 'Support · Tier 1' },
  'support-l2': { ru: 'Техподдержка · 2-я линия', en: 'Support · Tier 2' },
  'sales-role': { ru: 'Менеджер продаж', en: 'Sales Manager' },
};

/** Canonical navigation sections (keyed by SECTIONS[].key). */
export const SYSTEM_SECTIONS: Readonly<Record<string, BilingualLabel>> = {
  documents: { ru: 'Документооборот', en: 'Documents' },
  overview: { ru: 'Обзор', en: 'Overview' },
  channels: { ru: 'Каналы', en: 'Channels' },
  dev: { ru: 'Разработка', en: 'Development' },
  mail: { ru: 'Почта', en: 'Mail' },
  calendar: { ru: 'Календарь', en: 'Calendar' },
  chronicle: { ru: 'Хроника', en: 'Activity Log' },
  assistant: { ru: 'Ассистент', en: 'AI Assistant' },
  reports: { ru: 'Отчёты', en: 'Reports' },
  finance: { ru: 'Финансы', en: 'Finance' },
  settings: { ru: 'Настройка', en: 'Settings' },
  admin: { ru: 'Администрирование', en: 'Administration' },
};

/** Canonical field type names (keyed by FIELD_TYPES[].key). */
export const SYSTEM_FIELD_TYPES: Readonly<Record<string, BilingualLabel>> = {
  string: { ru: 'Строка', en: 'Single-Line Text' },
  text: { ru: 'Текст', en: 'Multi-Line Text' },
  number: { ru: 'Число', en: 'Number' },
  money: { ru: 'Деньги', en: 'Money' },
  checkbox: { ru: 'Чекбокс', en: 'Checkbox' },
  date: { ru: 'Дата', en: 'Date' },
  datetime: { ru: 'Дата и время', en: 'Date & Time' },
  period: { ru: 'Период времени', en: 'Time Period' },
  list: { ru: 'Список', en: 'Dropdown' },
  multilist: { ru: 'Набор значений', en: 'Multi-Select' },
  directory: { ru: 'Запись справочника', en: 'Directory Entry' },
  contact: { ru: 'Контакт', en: 'Contact' },
  employee: { ru: 'Сотрудник', en: 'Employee' },
  task: { ru: 'Задача', en: 'Task' },
  project: { ru: 'Проект', en: 'Project' },
  phone: { ru: 'Телефон', en: 'Phone' },
  email: { ru: 'Email', en: 'Email' },
  file: { ru: 'Файлы', en: 'Files' },
  location: { ru: 'Местоположение', en: 'Location' },
  calc: { ru: 'Вычисляемое поле', en: 'Formula Field' },
  address: { ru: 'Адрес', en: 'Address' },
  currency: { ru: 'Сумма с валютой', en: 'Currency Amount' },
  phone_field: { ru: 'Телефон (с меткой)', en: 'Labeled Phone' },
  email_field: { ru: 'Email (с меткой)', en: 'Labeled Email' },
  fullname: { ru: 'ФИО', en: 'Full Name' },
};

/** Canonical default & demo team names. */
export const SYSTEM_TEAMS: readonly BilingualLabel[] = [
  { ru: 'Основная команда', en: 'Main Team' },
  { ru: 'Отдел продаж', en: 'Sales' },
  { ru: 'Поддержка', en: 'Support' },
  { ru: 'Разработка', en: 'Engineering' },
];

const listValueLookup = buildPairLookup(SYSTEM_LIST_VALUES);
const statusSetLookup = buildPairLookup(SYSTEM_STATUS_SETS);
const fieldSetLookup = buildPairLookup(SYSTEM_FIELD_SETS);
const teamLookup = buildPairLookup(SYSTEM_TEAMS);

function buildPairLookup(pairs: readonly BilingualLabel[]): Map<string, BilingualLabel> {
  const map = new Map<string, BilingualLabel>();
  for (const pair of pairs) {
    if (!map.has(pair.ru)) map.set(pair.ru, pair);
    if (!map.has(pair.en)) map.set(pair.en, pair);
  }
  return map;
}

function ownLookup(dict: Readonly<Record<string, BilingualLabel>>, key: string | null | undefined): BilingualLabel | undefined {
  if (!key) return undefined;
  return Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : undefined;
}

export function localizeObjectTypeName(
  key: string | null | undefined,
  dbName: string,
  locale: Locale = getLocale(),
): string {
  return localizeSystemName(ownLookup(SYSTEM_OBJECT_TYPES, key), dbName, locale);
}

export function localizeStatusName(
  statusKey: string | null | undefined,
  dbName: string,
  objectTypeKey?: string | null,
  locale: Locale = getLocale(),
): string {
  const scoped = objectTypeKey && statusKey ? ownLookup(SYSTEM_STATUSES, `${objectTypeKey}:${statusKey}`) : undefined;
  const entry = scoped ?? ownLookup(SYSTEM_STATUSES, statusKey);
  return localizeSystemName(entry, dbName, locale);
}

export function localizeStatusSetName(dbName: string, locale: Locale = getLocale()): string {
  return localizeSystemName(statusSetLookup.get(dbName.trim()), dbName, locale);
}

export function localizeFieldName(
  fieldKey: string | null | undefined,
  dbName: string,
  objectTypeKey?: string | null,
  locale: Locale = getLocale(),
): string {
  const scoped = objectTypeKey && fieldKey ? ownLookup(SYSTEM_FIELDS, `${objectTypeKey}:${fieldKey}`) : undefined;
  const entry = scoped ?? ownLookup(SYSTEM_FIELDS, fieldKey);
  return localizeSystemName(entry, dbName, locale);
}

export function localizeFieldSetName(dbName: string, locale: Locale = getLocale()): string {
  return localizeSystemName(fieldSetLookup.get(dbName.trim()), dbName, locale);
}

export function localizeListOptionLabel(rawValueOrLabel: string, locale: Locale = getLocale()): string {
  return localizeSystemName(listValueLookup.get(rawValueOrLabel.trim()), rawValueOrLabel, locale);
}

export function localizePermissionRoleName(
  roleKey: string | null | undefined,
  dbName: string,
  locale: Locale = getLocale(),
): string {
  return localizeSystemName(ownLookup(SYSTEM_PERMISSION_ROLES, roleKey), dbName, locale);
}

export function localizeTeamName(dbName: string, locale: Locale = getLocale()): string {
  return localizeSystemName(teamLookup.get(dbName.trim()), dbName, locale);
}

export function localizeFieldPlaceholder(
  placeholder: string | undefined,
  locale: Locale = getLocale(),
): string | undefined {
  if (!placeholder) return placeholder;
  return localizeSystemName({ ru: '5 — по умолчанию', en: '5 — default' }, placeholder, locale);
}
