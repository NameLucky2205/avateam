// Модель списка записей: единые правила «что показать в строке».
//
// Зачем отдельным модулем: данные пришли импортом из Planfix и легли НЕ в поля
// метамодели, а в служебные ключи data._planfix*. Из-за этого список показывал
// прочерки там, где значение на самом деле есть. Все обращения к значениям идут
// только через эти функции — иначе широкий список и узкий рейл разъезжаются.

import type { RecordFull, RecordRow, StatusRow } from '../api';
import { dealStage } from './kanban-buckets';
import { contactDisplayName } from './contact-name';

/** Чем запись отвечает на «открыта ли»: статус и данные (хватает и строки календаря). */
export type StatusCarrier = Pick<RecordRow, 'statusKey' | 'data'>;

/** Статус из Planfix (лежит в data._planfixStatus у всех импортированных записей). */
export interface PlanfixStatus {
  id: number;
  name: string;
  color: string | null;
  isActive: boolean;
}

/** Ось группировки списка. */
export type GroupAxis = 'none' | 'project' | 'status' | 'due' | 'assignee' | 'team';

/** Пресет «жизненности»: что показывать по умолчанию. */
export type LifePreset = 'open' | 'all' | 'archive';

/** Высоты элементов списка (виртуализация считает смещения по ним). */
export const LIST_METRICS = {
  wide: { header: 30, row: 45, fold: 28 },
  rail: { header: 26, row: 56, fold: 26 },
} as const;

/** Колонку не показываем, если поле заполнено меньше чем у 10% видимых строк. */
export const COLUMN_MIN_FILL = 0.1;

/** Со скольки архивных записей в группе они сворачиваются в одну строку-катушку. */
export const ARCHIVE_FOLD_MIN = 20;

function dataOf(row: StatusCarrier): Record<string, unknown> {
  return (row.data ?? {}) as Record<string, unknown>;
}

/** Статус Planfix, если он сохранён у записи. */
export function planfixStatus(row: StatusCarrier): PlanfixStatus | null {
  const raw = dataOf(row)._planfixStatus;
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const name = typeof o.name === 'string' ? o.name : '';
  if (!name) return null;
  return {
    id: Number(o.id) || 0,
    name,
    color: typeof o.color === 'string' && o.color ? o.color : null,
    isActive: o.isActive !== false,
  };
}

/** Имя статуса: сначала системный, затем Planfix. Никогда не возвращает прочерк. */
export function statusName(row: RecordFull): string | null {
  if (row.statusName) return row.statusName;
  return planfixStatus(row)?.name ?? null;
}

/** Цвет статуса: сначала системный, затем Planfix. */
export function statusColor(row: RecordFull): string | null {
  if (row.statusColor) return row.statusColor;
  return planfixStatus(row)?.color ?? null;
}

/** Ключ статуса для фильтра и группировки. Для непере­несённых — «pf:<id>». */
export function statusKeyOf(row: RecordFull): string {
  if (row.statusKey) return row.statusKey;
  const pf = planfixStatus(row);
  return pf ? `pf:${pf.id}` : '∅';
}

/**
 * Запись «живая»? Системный статус решает через active, иначе — признак Planfix.
 * Когда не знаем — считаем живой: прятать запись из-за незнания нельзя.
 */
export function isOpen(row: StatusCarrier, statuses: readonly StatusRow[]): boolean {
  if (row.statusKey) {
    const st = statuses.find((s) => s.key === row.statusKey);
    if (st) return st.active;
  }
  const pf = planfixStatus(row);
  if (pf) return pf.isActive;
  return true;
}

/** В реестре договоров «действующий» — отдельный этап, а не любой незакрытый. */
export function isListedActive(row: RecordFull, statuses: readonly StatusRow[]): boolean {
  if (row.objectTypeKey === 'contract') {
    return row.statusKey === 'active' || (!row.statusKey && planfixStatus(row)?.id === 199);
  }
  if (row.objectTypeKey === 'deal' && row.statusKey) {
    const status = statuses.find((s) => s.key === row.statusKey);
    if (status) return dealStage(status).active;
  }
  return isOpen(row, statuses);
}

/** День из «гггг-мм-дд…» поля даты или null. */
function dayOf(raw: unknown): Date | null {
  const m = typeof raw === 'string' ? /^(\d{4})-(\d{2})-(\d{2})/.exec(raw.trim()) : null;
  if (!m) return null;
  const date = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Дата окончания договора: позднейшая из «Окончания» (data.end) и «Срока» (due_at).
 *
 * Было (жучки №126, №153): «Окончание» бралось первым, даже если «Срок» позже.
 * А «Окончание» у части договоров КЭП разбор текста взял из ссылки на закон
 * («от 6 апреля 2011 года № 63-ФЗ» + 5 лет = 06.04.2016) — и договор со сроком
 * до 2027 года числился истёкшим: баннер писал «С истёкшей датой окончания: 63»
 * при 36 истёкших на деле. Договор действует, пока не прошла последняя из
 * известных дат окончания.
 *
 * «Окончание» не заполнено, а «Срок» есть — это и есть дата окончания: у
 * перенесённых договоров срок лежит в due_at (жучок №90).
 */
export function contractEndDate(row: RecordFull): Date | null {
  const due = row.dueAt ? new Date(row.dueAt) : null;
  const dates = [
    dayOf(dataOf(row).end),
    due && !Number.isNaN(due.getTime()) ? new Date(due.getFullYear(), due.getMonth(), due.getDate()) : null,
  ].filter((d): d is Date => d != null);
  if (!dates.length) return null;
  return dates.reduce((latest, d) => (d > latest ? d : latest));
}

/** Пометка качества срока для договора, который пока числится действующим. */
export function contractTermIssue(row: RecordFull, today = new Date()): 'expired' | 'missing' | null {
  if (row.objectTypeKey !== 'contract' || !isListedActive(row, [])) return null;
  const end = contractEndDate(row);
  if (!end) return 'missing';
  const current = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  return end < current ? 'expired' : null;
}

/**
 * Имена системных исполнителей (без участников и наблюдателей).
 */
export function assigneeNames(row: RecordFull): string[] {
  return (row.assignees ?? [])
    .filter((a) => !a.role || a.role === 'assignee')
    .map((a) => (a.name ?? '').trim())
    .filter(Boolean);
}

/** Номер договора: из поля метамодели, иначе распознаём в названии («№ 33 от …»). */
export function contractNo(row: RecordFull, numberFieldKey: string | null): string | null {
  if (numberFieldKey) {
    const v = dataOf(row)[numberFieldKey];
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (typeof v === 'number') return String(v);
  }
  const m = /№\s*([\wЀ-ӿ][\wЀ-ӿ\-/]*)/.exec(row.title ?? '');
  return m?.[1] ?? null;
}

/** Классификация срока — общая для фильтра и оси группировки «по сроку». */
export type DueBucket = 'overdue' | 'today' | 'week' | 'future' | 'done' | 'none';

/**
 * Корзина срока. finished — запись уже завершена (выиграна, выполнена, отменена).
 *
 * Завершённая запись не бывает просроченной: выигранная сделка со сроком в
 * прошлом красилась красным и попадала в группу «Просрочено» — работа сделана,
 * а система требовала её сделать. Для таких — отдельная корзина «Завершено».
 */
export function dueBucket(dueAt: string | null, finished = false): DueBucket {
  if (finished) return 'done';
  if (!dueAt) return 'none';
  const t = new Date(dueAt).getTime();
  if (Number.isNaN(t)) return 'none';
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const today = start.getTime();
  const day = 86_400_000;
  if (t < today) return 'overdue';
  if (t < today + day) return 'today';
  if (t < today + 7 * day) return 'week';
  return 'future';
}

export const DUE_LABELS: Record<DueBucket, string> = {
  overdue: 'Просрочено',
  today: 'Сегодня',
  week: 'На этой неделе',
  future: 'Позже',
  done: 'Завершено',
  none: 'Без срока',
};

const DUE_ORDER: DueBucket[] = ['overdue', 'today', 'week', 'future', 'done', 'none'];
export function dueOrder(b: DueBucket): number {
  return DUE_ORDER.indexOf(b);
}

/** Нормализация для сравнения: регистр, кавычки, пунктуация и пробелы не важны. */
function norm(v: string): string {
  return v.toLowerCase().replace(/[«»"'()·.,\-—–]/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Значение повторяет заголовок? У части договоров название — это и есть имя
 * контрагента, и подпись под заголовком превращалась в дубль.
 */
function echoesTitle(title: string | null, value: string): boolean {
  const t = norm(title ?? '');
  const v = norm(value);
  if (!t || !v) return false;
  return t.includes(v) || v.includes(t);
}

/**
 * Вторая строка в узком рейле: первое РАЗЛИЧАЮЩЕЕ значение, какое есть у записи.
 * Поле, совпадающее с осью группировки, пропускаем — оно уже в заголовке группы.
 * Пусто — значит второй строки не будет; прочерк не показываем никогда.
 */
export function bestIdentifier(
  row: RecordFull,
  axis: GroupAxis,
  numberFieldKey: string | null = null,
): string | null {
  // Сравниваем с тем, что стоит в первой строке, — у договора это вид, а не
  // название (saleTitle). Название, если оно другое, само становится подписью:
  // договор «Secret Net Studio» под ним — «УФНС по РС(Я)» (жучок №224).
  const shown = saleTitle(row);
  const candidates: (string | null)[] = [
    row.counterpartyName,
    row.objectTypeKey === 'contract' && shown !== row.title ? row.title : null,
    axis === 'project' ? null : row.projectName,
    axis === 'status' ? null : statusName(row),
  ];
  for (const c of candidates) {
    if (c && !echoesTitle(shown, c)) return c;
  }
  /*
   * Номер берём только из настоящего поля.
   *
   * contractNo умеет ещё и вытащить «№ 33» из названия — для договора это
   * удобно, но здесь под заголовком выводится подпись К ЭТОМУ ЖЕ заголовку:
   * проект «Реконструкция № 33 участка» получал вторую строку «№ 33»,
   * переписанную из первой. Номер, взятый из названия, ничего не добавляет —
   * он уже на экране.
   */
  const no = numberFieldKey ? contractNo(row, numberFieldKey) : null;
  if (no && !echoesTitle(shown, no)) return `№ ${no}`;
  const names = assigneeNames(row);
  return names[0] ?? null;
}

/** Что нужно от записи, чтобы назвать её в списке: тип, название и данные. */
export type TitleCarrier = Pick<RecordFull, 'objectTypeKey' | 'title'> & { data?: RecordFull['data'] | null };

/**
 * Что продаём по договору — для показа вместо названия. В Planfix договоры
 * названы по организации («ГБУ "Северная ЦРБ"»), а в списке нужнее предмет:
 * «КриптоПро», «Договор КЭП». Контрагент при этом виден в своём столбце, а в
 * узком списке и на доске — второй строкой (titleAside).
 *
 * Одно название во всех видах: таблица, узкий список рядом с карточкой и доска
 * берут его отсюда. Было — в таблице «Secret Net Studio», а в узком списке и на
 * доске договоров та же запись #40958 называлась «УФНС по региону» (жучок №224).
 *
 * Порядок: вид договора → первая позиция номенклатуры → предмет из документа.
 * Если ничего не нашлось — возвращаем исходное название, а не пустоту.
 */
export function saleTitle(row: TitleCarrier): string {
  // Только договор: у контрагента data.kind — вид организации («Компания»),
  // и весь список контрагентов назывался «Компания» (жучок №89).
  // Контакт с ником-заглушкой («🧟», «.») — «Без имени · телефон» (жучок №199).
  if (row.objectTypeKey === 'contact') return contactDisplayName(row) || '(без названия)';
  if (row.objectTypeKey !== 'contract') return row.title || '(без названия)';
  const d = (row.data ?? {}) as Record<string, unknown>;

  const kind = typeof d.kind === 'string' ? d.kind.trim() : '';
  if (kind) return kind;

  const items = Array.isArray(d.items) ? d.items : [];
  const firstItem = items.find((v): v is string => typeof v === 'string' && v.trim().length >= 8);
  if (firstItem) return shorten(firstItem.trim(), 70);

  const subject = typeof d.subject === 'string' ? d.subject.trim() : '';
  if (subject.length >= 20) return shorten(subject, 70);

  return row.title || '(без названия)';
}

/**
 * Чья это запись, когда первой строкой стоит не название: у договора с видом
 * «Secret Net Studio» — контрагент, а без него — само название («УФНС по
 * РС(Я)»). Для доски, где столбца «Контрагент» нет. null — подпись не нужна.
 */
export function titleAside(row: TitleCarrier & { counterpartyName?: string | null }): string | null {
  if (row.objectTypeKey !== 'contract') return null;
  const shown = saleTitle(row);
  for (const c of [row.counterpartyName ?? null, row.title]) {
    if (c && c !== shown && !echoesTitle(shown, c)) return c;
  }
  return null;
}

/** Обрезать по границе слова, не посреди слова. */
function shorten(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit);
  const space = cut.lastIndexOf(' ');
  return `${(space > limit * 0.6 ? cut.slice(0, space) : cut).trim()}…`;
}

/** Короткая дата для строки списка: «12.09», для прошлых лет — «12.09.24». */
export function shortDate(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return sameYear ? `${dd}.${mm}` : `${dd}.${mm}.${String(d.getFullYear()).slice(2)}`;
}

/** Доля строк, у которых значение непустое — для авто-скрытия колонок. */
export function fillRate<T>(rows: readonly T[], get: (r: T) => unknown): number {
  if (!rows.length) return 0;
  let filled = 0;
  for (const r of rows) {
    const v = get(r);
    if (v == null) continue;
    if (typeof v === 'string' && !v.trim()) continue;
    if (Array.isArray(v) && !v.length) continue;
    filled++;
  }
  return filled / rows.length;
}

const RUB_WHOLE = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
const RUB_KOPECKS = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * Сумма в рублях для списка: целые — без копеек, с копейками — ровно две цифры.
 *
 * toLocaleString по умолчанию печатал до трёх знаков и без нулей в конце:
 * сумма группы выходила «4 562 459,1 ₽» рядом с целыми (жучок №169), а
 * сложение дробей давало хвосты вроде «,099999». Округляем до копейки.
 */
export function formatRub(n: number): string {
  const cents = Math.round(n * 100);
  const fmt = cents % 100 === 0 ? RUB_WHOLE : RUB_KOPECKS;
  return `${fmt.format(cents / 100)} ₽`;
}
