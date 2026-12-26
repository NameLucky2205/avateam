// Чистые хелперы виджета календаря: границы недели/дня, форматирование дат/времени
// (ru-RU), группировка событий по дням, метаданные провайдеров и выбор цвета события.
//
// Все функции чистые и иммутабельные: объекты Date не мутируются — для каждой
// операции создаётся новый Date. Строгий TS без any.
import type { CalendarEvent, CalendarProvider } from '../api';

// Миллисекунд в сутках — для безопасного сдвига Date через timestamp (без мутаций).
const MS_PER_DAY = 86_400_000;

/** Начало суток (локальное) для переданной даты, без мутации исходного Date. */
export function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/** Конец суток (последняя миллисекунда) для переданной даты. */
export function endOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59, 999);
}

/**
 * Понедельник недели, в которую попадает дата (локальное начало дня).
 * getDay(): 0=Вс..6=Сб → нормализуем к Пн=0..Вс=6 и отнимаем смещение.
 */
export function weekStart(date: Date): Date {
  const offset = (date.getDay() + 6) % 7;
  const monday = new Date(date.getFullYear(), date.getMonth(), date.getDate() - offset);
  return startOfDay(monday);
}

/** Воскресенье недели (конец суток), в которую попадает дата. */
export function weekEnd(date: Date): Date {
  const start = weekStart(date);
  const sunday = new Date(start.getTime() + 6 * MS_PER_DAY);
  return endOfDay(sunday);
}

/** Диапазон одних суток (начало/конец) для переданной даты. */
export function dayRange(date: Date): { from: Date; to: Date } {
  return { from: startOfDay(date), to: endOfDay(date) };
}

/** Сдвиг даты на целое число суток (иммутабельно, через timestamp). */
export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * MS_PER_DAY);
}

/** Стабильный локальный ключ дня вида «2026-6-25» (без UTC-сдвигов). */
export function dayKey(date: Date): string {
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

/** Сегодня ли указанная дата (по локальному ключу дня). */
export function isToday(date: Date): boolean {
  return dayKey(date) === dayKey(new Date());
}

// --- форматтеры (ru-RU) ---
const timeFmt = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' });
const dayFmt = new Intl.DateTimeFormat('ru-RU', { weekday: 'short', day: 'numeric', month: 'long' });
const rangeFmt = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short' });

/** Время «ЧЧ:ММ» из ISO-строки; пустая строка, если дата невалидна. */
export function formatTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : timeFmt.format(d);
}

/** Полная подпись дня «пн, 30 июня» из Date. */
export function formatDay(date: Date): string {
  return dayFmt.format(date);
}

/**
 * Заглавная только первая буква заголовка. CSS capitalize поднимал каждое
 * слово: «12 Окт. — 18 Окт.» (жучок №101), а месяцы в русском — строчные.
 */
export function capitalizeFirst(text: string): string {
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

/** «1 событие», «3 события», «11 событий» — число со словом в нужном падеже (жучок №123). */
export function eventsCountLabel(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return `${n} событие`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${n} события`;
  return `${n} событий`;
}

/** Краткая подпись диапазона «30 июн. — 6 июл.» для заголовка окна. */
export function formatRange(from: Date, to: Date): string {
  const left = rangeFmt.format(from);
  const right = rangeFmt.format(to);
  return left === right ? left : `${left} — ${right}`;
}

/** Группа событий одного дня: метаданные дня + отсортированный по времени список. */
export interface DayGroup {
  readonly key: string;
  readonly date: Date;
  readonly label: string;
  readonly isToday: boolean;
  readonly events: readonly CalendarEvent[];
}

/** Безопасный парс ISO-времени начала в timestamp; невалидное → +∞ (в конец). */
function startTimestamp(event: CalendarEvent): number {
  const t = new Date(event.startAt).getTime();
  return Number.isNaN(t) ? Number.POSITIVE_INFINITY : t;
}

/**
 * Группировка событий по дню начала. Дни и события внутри дня отсортированы по
 * времени начала (allDay-события идут первыми внутри дня). Иммутабельно: на вход
 * массив не мутируется.
 */
export function groupEventsByDay(events: readonly CalendarEvent[]): DayGroup[] {
  const buckets = new Map<string, CalendarEvent[]>();
  for (const event of events) {
    const start = new Date(event.startAt);
    if (Number.isNaN(start.getTime())) continue;
    const key = dayKey(start);
    const bucket = buckets.get(key);
    if (bucket) bucket.push(event);
    else buckets.set(key, [event]);
  }

  const groups: DayGroup[] = [];
  for (const [key, bucket] of buckets) {
    const sorted = [...bucket].sort((a, b) => {
      if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
      return startTimestamp(a) - startTimestamp(b);
    });
    const first = sorted[0];
    if (!first) continue;
    const date = startOfDay(new Date(first.startAt));
    groups.push({
      key,
      date,
      label: formatDay(date),
      isToday: isToday(date),
      events: sorted,
    });
  }

  return groups.sort((a, b) => a.date.getTime() - b.date.getTime());
}

/** Метаданные провайдера внешнего календаря (подпись, значок ДС, цвет). */
export interface ProviderMeta {
  readonly label: string;
  /** Имя значка ДС (@/components/icons) (компонент резолвится в UI-слое). */
  readonly icon: string;
  readonly defaultColor: string;
  /** Какое поле требуется для подключения: URL (caldav/ics) или email. */
  readonly credential: 'url' | 'email';
}

/** Справочник провайдеров внешних календарей. */
export const PROVIDER_META: Readonly<Record<CalendarProvider, ProviderMeta>> = {
  google: { label: 'Google Календарь', icon: 'Mail', defaultColor: '#4285f4', credential: 'email' },
  outlook: { label: 'Outlook / Microsoft 365', icon: 'Building2', defaultColor: '#0f6cbd', credential: 'email' },
  yandex: { label: 'Яндекс Календарь', icon: 'Globe', defaultColor: '#ff0000', credential: 'email' },
  caldav: { label: 'CalDAV', icon: 'Server', defaultColor: '#10b981', credential: 'url' },
  ics: { label: 'ICS-ссылка', icon: 'FileDown', defaultColor: '#f59e0b', credential: 'url' },
};

/** Безопасный доступ к метаданным провайдера (с фолбэком на ICS). */
export function providerMeta(provider: CalendarProvider): ProviderMeta {
  return PROVIDER_META[provider];
}

// Цвета по источнику события, когда у самого события цвет не задан.
const SOURCE_COLOR: Readonly<Record<CalendarEvent['source'], string>> = {
  task: '#6366f1',
  meeting: '#0ea5e9',
  external: '#94a3b8',
};

/** Итоговый цвет точки события: явный цвет события приоритетнее цвета источника. */
export function eventColor(event: CalendarEvent): string {
  const explicit = event.color?.trim();
  if (explicit) return explicit;
  return SOURCE_COLOR[event.source];
}
