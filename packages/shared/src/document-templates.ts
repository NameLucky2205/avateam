// Поля шаблонов договоров: {{party.inn}}, {{doc.date_text}} и так далее.
//
// Это единственный список. По нему сервер проверяет теги загруженного .docx
// и подставляет значения, а интерфейс рисует панель «Поля» с примерами и
// таблицу «поле — значение — откуда» при формировании. Раньше подсказки полей
// жили отдельно во фронтенде и отдельно в генераторе, и одно и то же поле
// называлось bank_corr в карточке и bank_corr_account в шаблоне — шаблон
// молча получал пустоту.

import { i18n, t, type Locale } from './i18n/core.js';

export type TemplateFieldGroup = 'doc' | 'contract' | 'party' | 'contact' | 'manager' | 'our';

/**
 * Как сравнивать значение поля при сверке: ИНН и счета — по цифрам, даты —
 * как даты, суммы — как числа, остальное — как текст без учёта регистра.
 */
export type TemplateFieldKind = 'text' | 'date' | 'money' | 'digits';

export interface TemplateFieldDef {
  /** Ключ в шаблоне: {{party.inn}}. */
  readonly key: string;
  /** Полная подпись — для сообщений вроде «Заполните: ИНН контрагента». */
  readonly label: string;
  /** Короткая подпись — для таблицы, где поля уже разложены по группам. */
  readonly short: string;
  readonly group: TemplateFieldGroup;
  readonly kind: TemplateFieldKind;
  /** Как значение выглядит в готовом договоре. */
  readonly example: string;
}

export interface TemplateFieldGroupDef {
  readonly label: string;
  /** Откуда берётся значение — колонка «откуда» при формировании. */
  readonly source: string;
}

/**
 * Где в интерфейсе настраиваются шаблоны. Раздел один — «Шаблоны документов»,
 * в нём две части: договоры Word (файл .docx с номером, редакциями и сверкой
 * экземпляра клиента) и печатные формы (текст с полями записи — КП, акт,
 * письмо). Было два пункта настроек рядом — «Шаблоны договоров (Word)» и
 * «Шаблоны документов», — и непонятно, какой из них нужен (жучок №202); ещё
 * раньше реквизиты нашей организации искали не в том из них (аудит 16.10.2026).
 */
export const TEMPLATES_SETTINGS = i18n('Настройки → Шаблоны документов → Договоры Word');
export const PRINT_FORMS_SETTINGS = i18n('Настройки → Шаблоны документов → Печатные формы');
/** Где задаются условия дела: сумма, условия оплаты, сроки (окно «Условия и исполнение»). */
export const CASE_TERMS_SOURCE = i18n('Документооборот → дело → «Деньги» → «Изменить сумму и условия»');

/**
 * Типы шаблонов Word, которые предлагаются записи этого типа, кроме «для
 * любого типа». Сделка оформляется договором: в её окне есть «Договоры по
 * шаблонам», а формирование от типа записи не зависит. Шаблон же загружают с
 * видом «Договор» — так стоит по умолчанию, — и у сделки было «Для типа
 * «Сделка» шаблонов документов нет» (жучок №202). Обратно правило не
 * действует: шаблон, заведённый для сделки (КП, спецификация), договору не
 * предлагаем. Одно правило для списка, формирования, сверки и подписи в настройках.
 */
export function templateTypesFor(recordTypeKey: string): string[] {
  return recordTypeKey === 'deal' ? ['deal', 'contract'] : [recordTypeKey];
}

/** templateTypeKey — тип шаблона; null — «для любого типа». */
export function templateAppliesTo(templateTypeKey: string | null, recordTypeKey: string): boolean {
  return templateTypeKey == null || templateTypesFor(recordTypeKey).includes(templateTypeKey);
}

export const TEMPLATE_FIELD_GROUPS: Readonly<Record<TemplateFieldGroup, TemplateFieldGroupDef>> = {
  doc: { label: i18n('Документ'), source: i18n('Проставляется при формировании') },
  contract: { label: i18n('Договор'), source: i18n('Карточка договора') },
  party: { label: i18n('Контрагент'), source: i18n('Карточка контрагента') },
  contact: { label: i18n('Контактное лицо'), source: i18n('Карточка контактного лица') },
  manager: { label: i18n('Ответственный'), source: i18n('Ответственный по карточке') },
  // Реквизиты нашей стороны лежат в карточке контрагента, которую выбрали в
  // настройках, — в самих настройках полей реквизитов нет (GitLab #122).
  our: {
    label: i18n('Наша организация'),
    source: i18n('Карточка нашей организации (выбирается: Настройки → Шаблоны документов → Договоры Word → Наша сторона)'),
  },
};

type Row = readonly [suffix: string, short: string, kind: TemplateFieldKind, example: string, label?: string];

function rows(group: TemplateFieldGroup, list: readonly Row[], labelOf: (short: string) => string): TemplateFieldDef[] {
  return list.map(([suffix, short, kind, example, label]) => ({
    key: `${group}.${suffix}`, short, kind, example, group, label: label ?? labelOf(short),
  }));
}

const DOC: readonly Row[] = [
  ['number', i18n('Номер'), 'text', 'У-015/26', i18n('Номер договора')],
  ['edition', i18n('Редакция'), 'text', '2', i18n('Номер редакции')],
  ['date', i18n('Дата'), 'date', '12.10.2026', i18n('Дата договора')],
  ['date_text', i18n('Дата словами'), 'date', '12 октября 2026 г.', i18n('Дата договора словами')],
  ['date_quoted', i18n('Дата в кавычках'), 'date', '«12» октября 2026 г.', i18n('Дата договора в кавычках')],
  ['city', i18n('Город'), 'text', 'Москва', i18n('Город заключения договора')],
];

const CONTRACT: readonly Row[] = [
  ['title', i18n('Название'), 'text', 'Сопровождение 1С на 2026 год', i18n('Название договора')],
  ['kind', i18n('Вид'), 'text', 'Услуги', i18n('Вид договора')],
  ['subject', i18n('Предмет'), 'text', 'оказание услуг по сопровождению программ 1С', i18n('Предмет договора')],
  ['payment_terms', i18n('Условия оплаты'), 'text', 'предоплата 100 % в течение 5 рабочих дней', i18n('Условия оплаты')],
  ['amount', i18n('Сумма'), 'money', '120 000,00', i18n('Сумма договора')],
  ['amount_words', i18n('Сумма прописью'), 'text', 'сто двадцать тысяч рублей 00 копеек', i18n('Сумма договора прописью')],
  ['amount_full', i18n('Сумма цифрами и прописью'), 'text', '120 000,00 (сто двадцать тысяч) рублей 00 копеек',
    i18n('Сумма договора цифрами и прописью')],
  ['vat_text', i18n('НДС'), 'text', 'в том числе НДС 22 % — 21 639,34 руб.', i18n('НДС по договору')],
  ['start_date', i18n('Начало'), 'date', '01.11.2026', i18n('Дата начала действия')],
  ['start_date_text', i18n('Начало словами'), 'date', '1 ноября 2026 г.', i18n('Дата начала действия словами')],
  ['end_date', i18n('Окончание'), 'date', '31.10.2027', i18n('Дата окончания действия')],
  ['end_date_text', i18n('Окончание словами'), 'date', '31 октября 2027 г.', i18n('Дата окончания действия словами')],
  ['due_date', i18n('Срок исполнения'), 'date', '30.11.2026', i18n('Срок исполнения')],
  ['due_date_text', i18n('Срок исполнения словами'), 'date', '30 ноября 2026 г.', i18n('Срок исполнения словами')],
  ['monthly', i18n('Ежемесячный платёж'), 'money', '10 000,00', i18n('Ежемесячный платёж')],
  ['monthly_words', i18n('Ежемесячный платёж прописью'), 'text', 'десять тысяч рублей 00 копеек',
    i18n('Ежемесячный платёж прописью')],
  // NDA (п. 3 и п. 6 образца): лица с доступом и партнёрское соглашение, срок которого задаёт срок обязательств.
  ['access_persons', i18n('Лица с доступом'), 'text', 'Иванов Иван Иванович ivanov@romashka.ru, Петрова Анна Сергеевна petrova@romashka.ru',
    i18n('Лица Стороны 2 с доступом к конфиденциальной информации (ФИО и email, через запятую)')],
  ['related_number', i18n('Номер связанного договора'), 'text', '01', i18n('Номер партнёрского соглашения, на которое ссылается NDA')],
  ['related_date_quoted', i18n('Дата связанного договора в кавычках'), 'date', '«19» июня 2026 г.',
    i18n('Дата партнёрского соглашения, на которое ссылается NDA, в кавычках')],
];

// Реквизиты стороны: у контрагента и у нашей организации набор одинаковый,
// иначе шаблон «зеркального» договора не собрать.
const REQUISITES: readonly Row[] = [
  ['name', i18n('Наименование'), 'text', 'ООО «Ромашка»'],
  ['legal_name', i18n('Полное наименование'), 'text', 'Общество с ограниченной ответственностью «Ромашка»'],
  ['inn', i18n('ИНН'), 'digits', '7701234567'],
  ['kpp', i18n('КПП'), 'digits', '770101001'],
  ['ogrn', i18n('ОГРН'), 'digits', '1027700123456'],
  ['legal_address', i18n('Юридический адрес'), 'text', '125009, г. Москва, ул. Тверская, д. 7'],
  ['bank_name', i18n('Банк'), 'text', 'ПАО Сбербанк'],
  ['bank_bik', i18n('БИК банка'), 'digits', '044525225'],
  ['bank_account', i18n('Расчётный счёт'), 'digits', '40702810938000012345'],
  ['bank_corr', i18n('Корр. счёт'), 'digits', '30101810400000000225'],
  ['ceo', i18n('Руководитель'), 'text', 'Иванов Иван Иванович'],
  // Должность и фамилия с инициалами — для строки подписи под договором.
  ['ceo_post', i18n('Должность руководителя'), 'text', 'Генеральный директор'],
  ['ceo_short', i18n('Руководитель: фамилия и инициалы'), 'text', 'Иванов И.И.'],
  // «В лице кого» — одной строкой с основанием полномочий: так её и вставляют в преамбулу.
  ['signer', i18n('Подписант'), 'text', 'генерального директора Иванова Ивана Ивановича, действующего на основании Устава'],
  ['email', 'Email', 'text', 'info@romashka.ru'],
  ['phone', i18n('Телефон'), 'text', '+7 495 123-45-67'],
  // Строка реквизитов без пустых мест: «КПП , ОГРН , р/с  в , БИК , к/с .» из
  // образца — это необязательные поля, оставшиеся пустыми (GitLab #124).
  // Условий в шаблонах нет, поэтому пустые реквизиты выпадают из строки здесь.
  ['requisites', i18n('Реквизиты'), 'text',
    'ИНН 7701234567, КПП 770101001, ОГРН 1027700123456, адрес: 125009, г. Москва, ул. Тверская, д. 7, р/с 40702810938000012345 в ПАО Сбербанк, БИК 044525225, к/с 30101810400000000225'],
];

const CONTACT: readonly Row[] = [
  ['name', i18n('ФИО'), 'text', 'Петрова Анна Сергеевна'],
  ['email', 'Email', 'text', 'petrova@romashka.ru'],
  ['phone', i18n('Телефон'), 'text', '+7 912 345-67-89'],
];

const MANAGER: readonly Row[] = [
  ['name', i18n('ФИО'), 'text', 'Сидоров Пётр Алексеевич'],
  ['email', 'Email', 'text', 'sidorov@example.ru'],
];

export const TEMPLATE_FIELDS: readonly TemplateFieldDef[] = Object.freeze([
  ...rows('doc', DOC, (s) => s),
  ...rows('contract', CONTRACT, (s) => s),
  ...rows('party', REQUISITES, (s) => `${s} контрагента`),
  ...rows('contact', CONTACT, (s) => `${s} контактного лица`),
  ...rows('manager', MANAGER, (s) => `${s} ответственного`),
  ...rows('our', REQUISITES, (s) => `${s} нашей организации`),
]);

const BY_KEY: ReadonlyMap<string, TemplateFieldDef> = new Map(TEMPLATE_FIELDS.map((f) => [f.key, f]));

/** Поле по ключу. Map, а не объект: «__proto__» и «constructor» полями не притворятся. */
export function templateFieldByKey(key: string): TemplateFieldDef | undefined {
  return BY_KEY.get(key);
}

/*
 * Откуда значение поля, если не из группы целиком.
 *
 * Было: подсказка у пустого поля везде говорила «заполните в карточке», а
 * город, НДС и номер в карточке не заполняются — город и НДС задаются в
 * настройках шаблонов, номер — правилом шаблона (аудит 16.10.2026). Стало:
 * у таких полей свой источник, у остальных — источник группы.
 */
const FIELD_SOURCES: ReadonlyMap<string, string> = new Map([
  ['doc.number', i18n('Номер из карточки или по правилу номера в настройках шаблона')],
  ['doc.city', i18n('Настройки → Шаблоны документов → Договоры Word → Город заключения')],
  ['contract.vat_text', i18n('Настройки → Шаблоны документов → Договоры Word → НДС')],
  // Условия оплаты хранятся в деле Документооборота, а не в карточке договора:
  // подсказка «Карточка договора» отправляла искать поле, которого там нет (GitLab #123).
  ['contract.payment_terms', CASE_TERMS_SOURCE],
]);

/** Локализованная подпись группы полей шаблона. */
export function templateFieldGroupLabel(group: TemplateFieldGroup, locale?: Locale): string {
  return t(TEMPLATE_FIELD_GROUPS[group].label, undefined, locale);
}

/** Локализованная полная подпись поля шаблона. */
export function templateFieldLabel(fieldOrKey: TemplateFieldDef | string, locale?: Locale): string {
  const field = typeof fieldOrKey === 'string' ? templateFieldByKey(fieldOrKey) : fieldOrKey;
  if (!field) return typeof fieldOrKey === 'string' ? fieldOrKey : '';
  const short = t(field.short, undefined, locale);
  switch (field.group) {
    case 'party': return t('{field} контрагента', { field: short }, locale);
    case 'contact': return t('{field} контактного лица', { field: short }, locale);
    case 'manager': return t('{field} ответственного', { field: short }, locale);
    case 'our': return t('{field} нашей организации', { field: short }, locale);
    default: return t(field.label, undefined, locale);
  }
}

/** Локализованная короткая подпись поля шаблона. */
export function templateFieldShortLabel(field: TemplateFieldDef, locale?: Locale): string {
  return t(field.short, undefined, locale);
}

/** Откуда берётся значение поля — колонка «откуда» и подсказка у пустого поля. */
export function templateFieldSource(key: string): string {
  const own = FIELD_SOURCES.get(key);
  if (own) return t(own);
  const group = templateFieldByKey(key)?.group ?? 'doc';
  return t(TEMPLATE_FIELD_GROUPS[group].source);
}

/**
 * «Не заполнено: ИНН контрагента, КПП контрагента (Карточка контрагента);
 * Город заключения договора (Настройки → …)» — что заполнить и где. Один текст
 * и в предпросмотре, и в отказе сервера.
 */
export function describeMissing(fields: ReadonlyArray<{ readonly label: string; readonly source: string }>): string {
  const bySource = new Map<string, string[]>();
  for (const f of fields) bySource.set(f.source, [...(bySource.get(f.source) ?? []), f.label]);
  const list = [...bySource].map(([source, labels]) => `${labels.join(', ')} (${source})`).join('; ');
  return t('Не заполнено: {list}', { list });
}
