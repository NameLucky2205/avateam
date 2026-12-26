// Подписи «договоров по шаблонам» для интерфейса — без Vue, чтобы проверялись тестами.
// Отличия подписываются словами («удалено», «добавлено»), а не только цветом:
// цвет различают не все, и при печати он теряется.

import { TEMPLATE_FIELDS, templateAppliesTo, templateFieldByKey } from '@avateam/shared';
import { homePath, recordPath } from '../../records/record-link';
import type { CompareFinding, CompareVerdict, DocumentLine, EditionRow, FieldState, PreviewField, SourceLink } from './templates-api';
import { i18n, t as tr } from '@/i18n';

export type Tone = 'ok' | 'warn' | 'bad' | 'muted';
export interface Chip { text: string; tone: Tone }

const VERDICTS: Record<CompareVerdict, Chip> = {
  match: { text: i18n('соответствует'), tone: 'ok' },
  differs: { text: i18n('есть отличия'), tone: 'warn' },
  unrelated: { text: i18n('не похож ни на один шаблон'), tone: 'bad' },
  impossible: { text: i18n('сверка невозможна'), tone: 'muted' },
};

export function verdictChip(verdict: CompareVerdict, summary?: string): Chip {
  const base = VERDICTS[verdict];
  return verdict === 'differs' && summary ? { ...base, text: summary } : { ...base, text: tr(base.text) };
}

// Сноски сверяются с жучка №223 — пункт в них называется так, чтобы его нашли в Word.
const PARTS: Record<CompareFinding['part'], string> = {
  body: '', header: i18n(' (верхний колонтитул)'), footer: i18n(' (нижний колонтитул)'), footnote: i18n(' (сноска)'), endnote: i18n(' (концевая сноска)'),
};

/** Заголовок находки в списке слева окна отличий. */
export function findingTitle(f: CompareFinding): string {
  const part = PARTS[f.part] ? tr(PARTS[f.part]) : '';
  switch (f.type) {
    case 'changed': return tr('Изменён пункт{v0}', { v0: part });
    case 'added': return tr('Добавлен пункт{v0}', { v0: part });
    case 'removed': return tr('Удалён пункт{v0}', { v0: part });
    case 'value': return tr('Другое значение: {v0}', { v0: f.field?.label ?? tr('поле') });
    case 'revision': return f.author ? tr('Непринятая правка — {v0}', { v0: f.author }) : tr('Непринятая правка');
    case 'comment': return f.author ? tr('Комментарий — {v0}', { v0: f.author }) : tr('Комментарий');
  }
}

/** Подпись находки в списке слева окна отличий без сырых тегов {{...}}. */
export function findingPreview(f: CompareFinding): string {
  if (f.field) {
    const actual = f.field.actual || tr('пусто');
    return `${f.field.expected} → ${actual}`;
  }
  const raw = f.reference ?? f.document ?? f.text ?? '';
  return raw.replace(/\{\{\s*([a-z0-9_.]+)\??\s*\}\}/gi, (_m, key: string) => {
    const def = templateFieldByKey(key);
    return def ? `«${def.label}»` : '…';
  });
}

/** С заглавной буквы для самостоятельных фраз в окне отличий. */
export function capitalizeSentence(text: string): string {
  const trimmed = text.trim();
  return trimmed ? trimmed.charAt(0).toUpperCase() + trimmed.slice(1) : '';
}

/** «12.10.2026» из «2026-10-12». */
export function ruDate(iso: string | null): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '');
  return m ? `${m[3]}.${m[2]}.${m[1]}` : '';
}

/** «Договор № У-015/26 от 12.10.2026 · ред. 3 · шаблон «Услуги» v2» */
export function editionTitle(e: EditionRow, templateName: string | null): string {
  const head = e.number
    ? (e.docDate ? tr('Договор № {v0} от {v1}', { v0: e.number, v1: ruDate(e.docDate) }) : tr('Договор № {v0}', { v0: e.number }))
    : e.name;
  const template = templateName ? tr(' · шаблон «{v0}» v{v1}', { v0: templateName, v1: e.version }) : '';
  return tr('{v0} · ред. {v1}{v2}', { v0: head, v1: e.edition, v2: template });
}

/** Отметки строки документа: актуальность, новая версия шаблона, последняя сверка. */
export function lineChips(line: DocumentLine): Chip[] {
  const chips: Chip[] = [];
  if (line.changedFields === null) chips.push({ text: tr('актуальность не проверить'), tone: 'muted' });
  else if (line.changedFields.length === 0) chips.push({ text: tr('актуален'), tone: 'ok' });
  else chips.push({ text: tr('изменились: {v0}', { v0: line.changedFields.map((f) => f.label).join(', ') }), tone: 'warn' });
  if (line.newTemplateVersion) chips.push({ text: tr('новая версия шаблона'), tone: 'warn' });
  if (line.lastComparison) {
    const v = verdictChip(line.lastComparison.verdict, line.lastComparison.summary);
    chips.push({ ...v, text: tr('сверка: {v0}', { v0: v.text }) });
  }
  return chips;
}

/*
 * Было: «Не заполнено — заполните в карточке» у любого пустого поля, включая
 * город, НДС и номер, которые задаются в настройках шаблонов (аудит 16.10.2026).
 * Стало: «Не заполнено», а где заполнить — колонка «Откуда» (source поля).
 */
export const FIELD_STATE_TEXT: Record<FieldState, string> = {
  filled: '',
  empty: i18n('Не заполнено'),
  hidden: i18n('Скрыто правами — сформирует администратор'),
};

/** Выбор контактного лица в окне формирования: из условий сделки, без контакта или конкретное. */
export type ContactChoice = 'terms' | 'none' | number;

/** Как выбор уходит на сервер: не задано — из условий сделки, null — без контакта. */
export function contactIdOf(choice: ContactChoice): number | null | undefined {
  if (choice === 'terms') return undefined;
  return choice === 'none' ? null : choice;
}

/**
 * Для каких записей предлагается шаблон — по тому же правилу, что на сервере
 * (templateAppliesTo): договорный шаблон и сделкам (жучок №202). Без подписи
 * админ не знал, что загруженный «для Договора» шаблон увидит и сделка.
 */
export function appliesLabel(templateTypeKey: string | null, types: ReadonlyArray<{ key: string; name: string }>): string {
  if (templateTypeKey == null) return tr('для записей любого типа');
  const names = types.filter((t) => templateAppliesTo(templateTypeKey, t.key)).map((t) => t.name);
  return tr('для записей: {v0}', { v0: (names.length ? names : [templateTypeKey]).join(', ') });
}

/**
 * Ссылка «откуда» поля: карточка, дело или настройки шаблонов. Открывается в
 * новой вкладке, чтобы окно формирования с выбранным шаблоном не терялось
 * (GitLab #120: перейти к пустым реквизитам из окна было нельзя).
 */
export function sourceHref(link: SourceLink | null | undefined): string | null {
  if (!link) return null;
  if (link.kind === 'record') return recordPath(link.id);
  if (link.kind === 'case') return `${homePath()}#view=documents&case=${link.id}`;
  return `${homePath()}#view=settings&s=documents&tpl=word`;
}

export interface FillPlace { source: string; href: string | null; labels: string[] }

/**
 * Пустые обязательные поля по местам, где их заполнить, — со ссылкой на место.
 * Одно место — одна строка: «Карточка нашей организации (#5): ОГРН, БИК — Открыть».
 */
export function fillPlaces(fields: ReadonlyArray<PreviewField>): FillPlace[] {
  const places = new Map<string, FillPlace>();
  for (const f of fields) {
    if (f.optional || f.state !== 'empty') continue;
    const place = places.get(f.source) ?? { source: f.source, href: sourceHref(f.sourceLink), labels: [] };
    places.set(f.source, { ...place, labels: [...place.labels, f.label] });
  }
  return [...places.values()];
}

export interface RequisiteState { key: string; label: string; filled: boolean }

const scalarText = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : typeof value === 'number' && Number.isFinite(value) ? String(value) : '';

/**
 * Реквизиты выбранной карточки нашей организации: что в ней заполнено, а
 * чего нет — видно прямо в настройках, а не при формировании договора
 * (GitLab #122). Правила те же, что у сервера (field-values.ts): наименование —
 * название карточки, юридический адрес — с запасным «Адресом из исходной базы».
 */
export function ownPartyRequisites(card: { title: string | null; data?: Record<string, unknown> | null }): RequisiteState[] {
  const data = card.data ?? {};
  // Почта и телефон для договора не обязательны, а «Руководитель: фамилия и инициалы» и «Реквизиты» — производные, не поля карточки.
  const skip = new Set(['our.email', 'our.phone', 'our.ceo_short', 'our.requisites']);
  return TEMPLATE_FIELDS.filter((f) => f.group === 'our' && !skip.has(f.key)).map((f) => {
    const key = f.key.slice('our.'.length);
    const value = key === 'name' ? scalarText(card.title)
      : key === 'legal_address' ? scalarText(data.legal_address) || scalarText(data.address) : scalarText(data[key]);
    return { key, label: f.short, filled: value !== '' };
  });
}
