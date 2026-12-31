// Данные для полей договора из карточек — с правами смотрящего.
//
// Формирование не зависит от типа записи: договор, сделка, задача — у любой
// записи есть название, данные, контрагент и ответственный. Условия сделки
// (document_workflow_cases) подмешиваются, если они есть.
//
// Права: значения берём глазами формирующего (getRecord с viewer скрывает
// поля без права просмотра). Чтобы человек понимал, почему поле пустое,
// сверяем с полной карточкой: значение есть, но ему не видно — «скрыто
// правами, сформирует администратор», а не «заполните в карточке».

import { pool } from '../../db.js';
import { accountTimezone } from '../../metamodel.js';
import { getRecord, type Viewer } from '../../records.js';
import { getTerms } from '../model.js';
import { planAmount } from '../home-calc.js';
import { detectHiddenFields, redactHiddenValues, templateFieldValues, type FieldValues, type PartySource, type TemplateSource } from './field-values.js';
import { dateInZone } from './ru-format.js';
import { getDocumentDefaults } from './settings.js';
import { templatesError } from './store.js';

export interface SourceOptions {
  /**
   * Контактное лицо: число — выбранное явно, null — «без контакта»,
   * не задано — из условий сделки. Явный выбор проверяется строго.
   */
  readonly contactId?: number | null;
  /**
   * Использует ли шаблон поля contact.*. Контакт из условий сделки, который
   * устарел (удалён, недоступен, перешёл к другому контрагенту), шаблону без
   * этих полей не мешает — его молча не берём.
   */
  readonly usesContact?: boolean;
  /** Дата договора YYYY-MM-DD; по умолчанию — сегодня в поясе аккаунта. */
  readonly docDate?: string | null;
  readonly edition: number;
  /** Номер для документа, если в карточке пусто, а номер будет присвоен. */
  readonly numberPreview?: string | null;
  /**
   * Наша сторона и город, если в настройках шаблонов они не заданы. Только для
   * типовых договоров вендора (editions.ts): их текст написан от лица одной
   * организации, и её реквизиты известны заранее (shared/contracts.ts).
   * Выбранная в настройках карточка и заданный город — главнее.
   */
  readonly ourFallback?: { readonly party: PartySource; readonly city: string } | null;
}

export interface LoadedSource {
  readonly record: { id: number; title: string; objectTypeKey: string; data: Record<string, unknown>; counterpartyId: number | null };
  readonly values: FieldValues;
  /** Поля, у которых значение есть, но формирующему его не видно. */
  readonly hidden: ReadonlySet<string>;
  readonly contactId: number | null;
  /**
   * Номер в карточке — из полной записи, без фильтра прав. Наружу его не
   * показываем (поле «Номер» может быть скрыто), но решать «присваивать или
   * нет» по пустоте, которую видит формирующий, нельзя: перезаписали бы номер.
   */
  readonly cardNumber: string | null;
  /** Наша организация из настроек — куда вести за её реквизитами (GitLab #122); null — не выбрана. */
  readonly ourParty: { readonly id: number; readonly title: string | null } | null;
}

type Rec = { id: number; title: string; data?: Record<string, unknown> | null; counterpartyId?: number | null; objectTypeKey?: string;
  startAt?: unknown; dueAt?: unknown; assignees?: Array<{ id: number; role: string }> };

const party = (rec: Rec | null): PartySource | null => (rec ? { title: rec.title, data: rec.data ?? {} } : null);

function localDate(value: unknown, tz: string): string | null {
  if (value == null || value === '') return null;
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : dateInZone(date, tz);
}

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);

async function manager(rec: Rec): Promise<{ name: string | null; email: string | null } | null> {
  const id = rec.assignees?.find((a) => a.role === 'assignee')?.id;
  if (!id) return null;
  const row = (await pool.query(`SELECT trim(name || ' ' || surname) AS name, email FROM users WHERE id = $1`, [id])).rows[0];
  return row ? { name: row.name || null, email: row.email || null } : null;
}

/** Обе версии карточки: глазами смотрящего и полная — для пометки «скрыто правами». */
async function pairOf(id: number | null | undefined, viewer: Viewer): Promise<[Rec | null, Rec | null]> {
  if (!id) return [null, null];
  return [await getRecord(id, viewer) as Rec | null, await getRecord(id) as Rec | null];
}

const NO_CONTACT = { id: null, pair: [null, null] as [Rec | null, Rec | null] };

/** Контакт годится: виден смотрящему, это контакт и он этого контрагента. */
function usableContact(contact: Rec | null, partyId: number | null): boolean {
  return !!contact && contact.objectTypeKey === 'contact' && !!partyId && contact.counterpartyId === partyId;
}

/*
 * Было: контакт из условий сделки, который удалили или перевели к другому
 * контрагенту, останавливал формирование любого шаблона — даже того, где нет
 * ни одного поля contact.*, и выбрать «без контакта» было нельзя (аудит
 * 16.10.2026). Стало: явный выбор проверяется строго; устаревший контакт из
 * условий шаблону без contact.* не мешает, а шаблону с ними — понятный отказ
 * с подсказкой, что выбрать.
 */
async function resolveContact(options: SourceOptions, fromTerms: number | null, partyId: number | null,
  viewer: Viewer): Promise<{ id: number | null; pair: [Rec | null, Rec | null] }> {
  if (options.contactId === null) return NO_CONTACT;
  const explicit = options.contactId !== undefined;
  const id = explicit ? options.contactId! : fromTerms;
  if (!id) return NO_CONTACT;
  const pair = await pairOf(id, viewer);
  if (usableContact(pair[0], partyId)) return { id, pair };
  if (explicit) templatesError('Выберите доступное контактное лицо этого контрагента');
  if (options.usesContact === false) return NO_CONTACT;
  templatesError('Контактное лицо из условий сделки недоступно или больше не относится к этому контрагенту — '
    + 'выберите другое контактное лицо или «Без контакта»');
}

interface Built { source: TemplateSource; full: TemplateSource; ourParty: LoadedSource['ourParty']; tz: string }

interface Context {
  readonly tz: string;
  readonly defaults: Awaited<ReturnType<typeof getDocumentDefaults>>;
  readonly terms: Awaited<ReturnType<typeof getTerms>>;
  readonly manager: Awaited<ReturnType<typeof manager>>;
}

/** Документ и договор — из одной версии карточки (смотрящего или полной). */
function baseOf(record: Rec, ctx: Context, options: SourceOptions): Omit<TemplateSource, 'party' | 'contact' | 'our'> {
  const { tz, defaults, terms } = ctx;
  const data = record.data ?? {};
  return {
    doc: { number: text(data.number) ?? options.numberPreview ?? null, edition: options.edition,
      date: options.docDate ?? dateInZone(new Date(), tz), city: defaults.city || options.ourFallback?.city || null },
    contract: {
      title: record.title, kind: text(data.kind) ?? text(data.doc_kind), subject: text(data.subject),
      paymentTerms: text(terms.paymentTerms), amount: planAmount(terms.amount, data.amount).amount, monthly: data.monthly,
      currency: terms.currency || 'RUB', vatRate: defaults.vatRate,
      startDate: localDate(data.start, tz) ?? localDate(record.startAt, tz),
      endDate: localDate(data.end, tz) ?? localDate(record.dueAt, tz),
      dueDate: terms.plannedDueAt ?? localDate(record.dueAt, tz),
      accessPersons: text(data.access_persons), relatedNumber: text(data.related_number), relatedDate: localDate(data.related_date, tz),
    },
    manager: ctx.manager,
  };
}

/*
 * Было: «полная» версия строилась из записи глазами смотрящего — поля карточки
 * договора, скрытые правами (сумма, предмет, номер), выглядели «Не заполнено —
 * заполните в карточке», хотя заполнены (аудит 16.10.2026). Стало: полная
 * версия — из записи без фильтра прав; разница с версией смотрящего и есть
 * «скрыто правами».
 */
async function build(record: Rec, fullRecord: Rec, viewer: Viewer, options: SourceOptions): Promise<Built & { contactId: number | null }> {
  const terms = await getTerms(record.id);
  const ctx: Context = { tz: await accountTimezone(), defaults: await getDocumentDefaults(), terms, manager: await manager(fullRecord) };
  const [partyRec, partyFull] = await pairOf(record.counterpartyId, viewer);
  const contact = await resolveContact(options, terms.contactId ?? null, record.counterpartyId ?? null, viewer);
  const [contactRec, contactFull] = contact.pair;
  const [ourRec, ourFull] = await pairOf(ctx.defaults.ownPartyId, viewer);
  // Запасная сторона — только когда карточка не выбрана вовсе: выбранную, но
  // скрытую правами запасной не подменяем — иначе в договор уйдут не те реквизиты.
  const fallback = ctx.defaults.ownPartyId ? null : options.ourFallback?.party ?? null;
  return {
    source: { ...baseOf(record, ctx, options), party: party(partyRec), contact: party(contactRec), our: party(ourRec) ?? fallback },
    full: { ...baseOf(fullRecord, ctx, options), party: party(partyFull), contact: party(contactFull), our: party(ourFull) ?? fallback },
    contactId: contact.id,
    // Название — глазами формирующего: чужую карточку по имени не раскрываем.
    ourParty: ctx.defaults.ownPartyId ? { id: ctx.defaults.ownPartyId, title: ourRec?.title ?? null } : null,
    tz: ctx.tz,
  };
}

/** Значения полей договора для записи — глазами смотрящего. */
export async function loadSource(recordId: number, viewer: Viewer, options: SourceOptions): Promise<LoadedSource> {
  const record = await getRecord(recordId, viewer) as Rec | null;
  if (!record) templatesError('Запись не найдена', 404);
  const fullRecord = (await getRecord(recordId) as Rec | null) ?? record;
  const { source, full, contactId, ourParty, tz } = await build(record, fullRecord, viewer, options);
  const rawValues = templateFieldValues(source);
  const everything = templateFieldValues(full);
  const hidden = detectHiddenFields(source, full, rawValues, everything);
  if (text(fullRecord.data?.number) != null && text(record.data?.number) == null) hidden.add('doc.number');
  if (text(fullRecord.data?.kind) != null && text(record.data?.kind) == null) hidden.add('contract.kind');
  if (localDate(fullRecord.data?.start, tz) != null && localDate(record.data?.start, tz) == null) {
    hidden.add('contract.start_date');
    hidden.add('contract.start_date_text');
  }
  if (localDate(fullRecord.data?.end, tz) != null && localDate(record.data?.end, tz) == null) {
    hidden.add('contract.end_date');
    hidden.add('contract.end_date_text');
  }
  const values = redactHiddenValues(rawValues, hidden);
  return {
    record: { id: record.id, title: record.title, objectTypeKey: record.objectTypeKey ?? '', data: record.data ?? {},
      counterpartyId: record.counterpartyId ?? null },
    values, hidden, contactId, cardNumber: text(fullRecord.data?.number), ourParty,
  };
}
