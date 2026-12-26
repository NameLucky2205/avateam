import type { CommunicationChannel, CommunicationQueueEntry } from '@avateam/shared';
import { i18n, intlLocale, t } from '@/i18n';

export const COMMUNICATION_CHANNELS: ReadonlyArray<{ key: CommunicationChannel; label: string; color: string }> = [
  { key: 'phone', label: i18n('Телефон'), color: '#b7791f' },
  { key: 'telegram', label: 'Telegram', color: '#229ed9' },
  { key: 'whatsapp', label: 'WhatsApp', color: '#178a4c' },
  { key: 'max', label: 'MAX', color: '#6852b5' },
  { key: 'email', label: 'Email', color: '#3976a8' },
];

export function communicationChannelLabel(channel: CommunicationChannel | null): string {
  const raw = COMMUNICATION_CHANNELS.find((item) => item.key === channel)?.label;
  return raw ? t(raw) : t('Обращение');
}

export function communicationRecordLabels(typeKey: string): { label: string; openLabel: string } {
  const labels = new Map([
    ['ticket', { label: t('Обращение'), openLabel: t('Открыть обращение') }],
    ['contact', { label: t('Контакт'), openLabel: t('Открыть контакт') }],
    ['counterparty', { label: t('Контрагент'), openLabel: t('Открыть контрагента') }],
    ['task', { label: t('Задача'), openLabel: t('Открыть задачу') }],
    ['deal', { label: t('Сделка'), openLabel: t('Открыть сделку') }],
    ['contract', { label: t('Договор'), openLabel: t('Открыть договор') }],
  ]);
  return labels.get(typeKey) ?? { label: t('Запись'), openLabel: t('Открыть запись') };
}

export function communicationResult(entry: CommunicationQueueEntry): { label: string; tone: string } {
  const positive = 'border-status-success-border bg-status-success-bg text-status-success-fg';
  const negative = 'border-status-danger-border bg-status-danger-bg text-status-danger-fg';
  const muted = 'border-border bg-muted/50 text-muted-foreground';
  if (entry.channel === 'phone') {
    switch (entry.call?.outcome) {
      case 'answered':
        if (entry.call.answerEvidence === 'operator') return { label: t('Ответил сотрудник'), tone: positive };
        return { label: entry.call.answerEvidence === 'pbx' ? t('Соединён с АТС') : t('Соединение установлено'), tone: muted };
      case 'missed': return { label: t('Пропущен'), tone: negative };
      case 'not_answered': return { label: t('Не дозвонились'), tone: negative };
      default: return { label: t('Результат неизвестен'), tone: muted };
    }
  }
  switch (entry.response.status) {
    case 'answered': return { label: t('Ответ отправлен'), tone: positive };
    case 'unanswered': return { label: t('Нет ответа'), tone: negative };
    case 'queued': return { label: t('Ответ в очереди'), tone: 'border-border bg-muted text-foreground' };
    case 'failed': return { label: t('Ответ не отправлен'), tone: negative };
    default: return { label: t('Результат неизвестен'), tone: muted };
  }
}

export function processingLabel(state: CommunicationQueueEntry['processing']['status']): string {
  return { needs_reply: t('Требует ответа'), in_progress: t('В работе'), handled: t('Обработано') }[state] ?? t('Статус неизвестен');
}

export function exactCommunicationTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? t('Время неизвестно') : date.toLocaleString(intlLocale(), { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function shortCommunicationTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleTimeString(intlLocale(), { hour: '2-digit', minute: '2-digit' });
}

export function shortCommunicationDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? t('Дата неизвестна') : date.toLocaleDateString(intlLocale(), { day: '2-digit', month: '2-digit' });
}

export function communicationDuration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return t('Нет данных');
  const whole = Math.floor(seconds);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const rest = whole % 60;
  return [hours ? t('{v0} ч', { v0: hours }) : '', minutes ? t('{v0} мин', { v0: minutes }) : '', rest || !whole ? t('{v0} с', { v0: rest }) : ''].filter(Boolean).join(' ');
}

export function callRouteState(state: string): string {
  const labels = new Map([
    ['new', t('Вызов поступил')], ['calling', t('Дозвон')], ['connected', t('Соединение')],
    ['disconnected', t('Соединение завершено')], ['end', t('Вызов завершён')],
  ]);
  return labels.get(state) ?? state;
}

const PHONE_LIKE = /^[+\d\s().-]+$/;
const digitsOf = (value: string): string => value.replace(/\D/g, '');
const normalizedText = (value: string): string => value.replace(/\s+/g, ' ').trim();

/**
 * Телефония присылает номер голыми цифрами «79000000049»: его не прочесть с
 * экрана и не продиктовать. Российский номер раскладываем по группам, всё
 * прочее (почта, добавочный, чат) оставляем как есть.
 */
export function formatCommunicationAddress(value: string): string {
  const trimmed = value.trim();
  if (!PHONE_LIKE.test(trimmed)) return trimmed;
  const digits = digitsOf(trimmed);
  const national = digits.length === 11 && (digits[0] === '7' || digits[0] === '8') ? digits.slice(1)
    : digits.length === 10 && digits[0] === '9' ? digits : null;
  if (!national) return trimmed;
  return `+7 ${national.slice(0, 3)} ${national.slice(3, 6)}-${national.slice(6, 8)}-${national.slice(8)}`;
}

export function communicationClientName(entry: CommunicationQueueEntry): string {
  const name = entry.contact?.title?.trim() || entry.recipient?.trim();
  return name ? formatCommunicationAddress(name) : t('Клиент не определён');
}

/**
 * Текст звонка телефония пишет сама («Входящий звонок 79000000049 завершён.»)
 * и повторяет номер, который уже стоит в имени клиента. Вместо него говорим,
 * что это был за звонок и сколько он длился; полный текст остаётся в подробностях.
 */
export function communicationSummary(entry: CommunicationQueueEntry): string {
  if (entry.channel === 'phone') {
    const kind = entry.direction === 'out' ? t('Исходящий звонок') : t('Входящий звонок');
    const seconds = entry.call?.durationSeconds;
    return seconds != null && seconds > 0 ? `${kind} · ${communicationDuration(seconds)}` : kind;
  }
  return normalizedText(entry.text ?? '') || t('Сообщение без текста');
}

// i18n-ignore: telephony auto-title stopwords (RU + EN) for deduplicating call captions
const AUTO_CALL_TITLE_WORDS = new Set(['входящий', 'исходящий', 'пропущенный', 'звонок', 'вызов', 'от', 'с', 'на', 'номер', 'номера', 'incoming', 'outgoing', 'missed', 'call', 'from', 'to', 'number']);

/**
 * Название связанной карточки показываем, только если оно что-то добавляет.
 * Карточка контакта называется именем клиента, а карточка звонка —
 * «Входящий звонок <номер>»; в строке журнала это третий повтор одного и того же.
 */
export function communicationRecordCaption(entry: CommunicationQueueEntry): string | null {
  const title = normalizedText(entry.recordTitle ?? '');
  if (!title) return null;
  const echoes = [entry.contact?.title, entry.recipient].filter((value): value is string => Boolean(value)).map((value) => normalizedText(value).toLowerCase());
  if (echoes.includes(title.toLowerCase())) return null;
  const phone = digitsOf(entry.recipient ?? '');
  const words = title.toLowerCase().replace(/[^a-zа-яё]+/g, ' ').trim().split(' ').filter(Boolean);
  const autoCallTitle = phone.length >= 7 && digitsOf(title).includes(phone) && words.every((word) => AUTO_CALL_TITLE_WORDS.has(word));
  return autoCallTitle ? null : title;
}

/**
 * «Нет ответа» у сообщения, которое стоит в очереди «Требует ответа», ничего не
 * сообщает: это одно и то же. Красная метка в каждой строке перестаёт выделять
 * действительно важное — пропущенный звонок или неотправленный ответ.
 */
export function visibleCommunicationResult(entry: CommunicationQueueEntry): { label: string; tone: string } | null {
  const impliedByQueue = entry.channel !== 'phone' && entry.response.status === 'unanswered' && entry.processing.status === 'needs_reply';
  return impliedByQueue ? null : communicationResult(entry);
}

const DAY_MS = 86_400_000;
const pad = (value: number): string => String(value).padStart(2, '0');
/** Дата в формате поля `<input type="date">` по местному времени, а не по UTC. */
const localDay = (date: Date): string => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const startOfDay = (date: Date): number => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

export function communicationDayLabel(date: Date, now: Date = new Date()): string {
  const daysAgo = Math.round((startOfDay(now) - startOfDay(date)) / DAY_MS);
  if (daysAgo === 0) return t('Сегодня');
  if (daysAgo === 1) return t('Вчера');
  const sameYear = date.getFullYear() === now.getFullYear();
  const text = date.toLocaleDateString(intlLocale(), { weekday: 'long', day: 'numeric', month: 'long', ...(sameYear ? {} : { year: 'numeric' }) })
    .replace(/\s*г\.$/, '');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export interface CommunicationDayGroup { key: string; label: string; entries: CommunicationQueueEntry[] }

/** Группирует подряд идущие строки одного дня; порядок строк задаёт сервер и не меняется. */
export function groupCommunicationsByDay(entries: readonly CommunicationQueueEntry[], now: Date = new Date()): CommunicationDayGroup[] {
  return entries.reduce<CommunicationDayGroup[]>((groups, entry) => {
    const date = new Date(entry.occurredAt);
    const valid = !Number.isNaN(date.getTime());
    const day = valid ? localDay(date) : 'unknown';
    const last = groups.at(-1);
    if (last && last.key.startsWith(`${day}:`)) return [...groups.slice(0, -1), { ...last, entries: [...last.entries, entry] }];
    return [...groups, { key: `${day}:${groups.length}`, label: valid ? communicationDayLabel(date, now) : t('Дата неизвестна'), entries: [entry] }];
  }, []);
}

/** В журнале верхняя граница включительна, в «Обзоре» — исключительна. */
export function incomingWindow(range: { dateFrom: string; dateTo: string; timeZone?: string }) {
  const end = new Date(Date.parse(range.dateTo) - 1);
  const local = new Intl.DateTimeFormat('sv-SE', { timeZone: range.timeZone });
  return { from: range.dateFrom, to: end.toISOString(), startDay: local.format(new Date(range.dateFrom)), endDay: local.format(end) };
}

export type CommunicationPeriod = 'all' | 'today' | 'week' | 'month' | 'custom';
export const COMMUNICATION_PERIODS: ReadonlyArray<{ key: CommunicationPeriod; label: string }> = [
  { key: 'all', label: i18n('За всё время') },
  { key: 'today', label: i18n('Сегодня') },
  { key: 'week', label: i18n('За 7 дней') },
  { key: 'month', label: i18n('За 30 дней') },
  { key: 'custom', label: i18n('Свой период') },
];
const PERIOD_DAYS = { today: 1, week: 7, month: 30 } as const;

/** Границы периода включительно, считая текущий день первым. */
export function communicationPeriodRange(period: Exclude<CommunicationPeriod, 'custom'>, now: Date = new Date()): { from: string; to: string } {
  if (period === 'all') return { from: '', to: '' };
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (PERIOD_DAYS[period] - 1));
  return { from: localDay(start), to: localDay(now) };
}

/**
 * Кто говорил с клиентом — для строки журнала. Имя из справочника АТС важнее
 * добавочного: «доб. 21» ничего не говорит тому, кто не помнит номера наизусть.
 */
export function communicationAnsweredBy(entry: CommunicationQueueEntry): string {
  if (entry.response.answeredBy) return t('ответил {v0}', { v0: entry.response.answeredBy.name });
  const person = entry.call?.answeredBy;
  const name = entry.call?.initiatedBy?.name || person?.employeeName || person?.displayName;
  if (name) return entry.direction === 'out' ? t('звонил {v0}', { v0: name }) : t('принял {v0}', { v0: name });
  return person?.extension ? t('доб. {v0}', { v0: person.extension }) : '';
}

/** Есть ли у звонка сохранённая запись разговора — чтобы в журнале было видно, что можно послушать. */
export function communicationHasRecording(entry: CommunicationQueueEntry): boolean {
  return entry.channel === 'phone' && entry.call?.recording === 'stored';
}
