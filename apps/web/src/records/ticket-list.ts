/**
 * Список обращений как очередь: кто ждёт и сколько, можно ли взять обращение
 * прямо из строки, какой порядок по умолчанию и сколько записей в рабочих
 * пресетах.
 *
 * Было (аудит 22.11.2026, AVA-61414): время ожидания клиента жило только во
 * всплывающей подсказке над синей точкой, у ничьего обращения колонки
 * «Исполнители» и «Время реакции» были пустыми, а взять обращение можно было
 * только из карточки. Порядок «сначала новые» ставил наверх того, кто ждёт
 * меньше всех.
 *
 * Модуль без сети: его читает каталог колонок (list-columns.ts). Числа у
 * пресетов — в ticket-queue-counts.ts.
 */
import { formatReaction, reactionSeconds, type CommunicationChannel } from '@avateam/shared';
import type { RecordFull } from '../api';
import { COMMUNICATION_CHANNELS } from '../channels/communication-view';
import type { FilterConditions } from '../filters';
import type { SortState } from './list-columns';
import { CLOSED_TICKET_STATUSES, PAUSED_TICKET_STATUSES, ticketQueueState } from './ticket-queue';
import { t, intlLocale } from '@/i18n';

/** Обращение на паузе SLA (статус «Ждёт клиента» или явный флаг паузы). */
export function isTicketSlaPaused(
  row: Pick<RecordFull, 'objectTypeKey' | 'statusKey'> & { slaPaused?: boolean | null; slaPausedAt?: string | null },
): boolean {
  return row.objectTypeKey === 'ticket'
    && (PAUSED_TICKET_STATUSES.has(row.statusKey ?? '') || Boolean(row.slaPaused) || Boolean(row.slaPausedAt));
}

type Assignee = { id: number; name: string; role?: string };

/**
 * Исполнители — без участников и наблюдателей. Операторов линии добавляют к
 * обращению участниками, чтобы они его видели; ничьим оно от этого быть не
 * перестаёт (то же правило, что у фильтра «Без исполнителя» в filters.ts).
 */
export function executors(row: RecordFull): Assignee[] {
  const all = (row.assignees ?? []) as Assignee[];
  return all.filter((person) => person.role == null || person.role === 'assignee');
}

/** Состояние очереди строки — то же правило, что у полосы в карточке (ticket-queue.ts). */
function queueKind(row: RecordFull, now: Date): string {
  return ticketQueueState({
    objectTypeKey: row.objectTypeKey,
    statusKey: row.statusKey ?? null,
    createdAt: row.createdAt,
    takenAt: row.takenAt ?? null,
    takenBy: row.takenBy ?? null,
    takenByName: row.takenByName ?? null,
    assignees: executors(row),
    legacy: (row.data as Record<string, unknown> | undefined)?._planfixId != null,
    slaPaused: isTicketSlaPaused(row),
  }, null, now).kind;
}

/** Ничьё открытое обращение из своей очереди: его можно взять из строки. */
export function canTakeFromList(row: RecordFull, now: Date = new Date()): boolean {
  return row.objectTypeKey === 'ticket' && queueKind(row, now) === 'queue';
}

/**
 * С какого момента клиент ждёт ответа.
 *
 * Обычно — с его последнего сообщения (сервер, helpdesk/waiting.ts). Но у
 * ничьего обращения последнее слово бывает за автоответом «мы получили ваше
 * письмо», и тогда сервер считает, что ждать нечего, хотя человек обращение
 * ещё не открывал. Такое считаем с поступления, как полоса в карточке.
 */
export function waitingSince(row: RecordFull, now: Date = new Date()): string | null {
  if (row.clientWaitingSince) return row.clientWaitingSince;
  return canTakeFromList(row, now) ? row.createdAt : null;
}

/** Сегодня — «14:32», иначе дата с годом и время (правило владельца 12.10.2026). */
export function stampLabel(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  const time = d.toLocaleTimeString(intlLocale(), { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === now.toDateString() ? time : `${d.toLocaleDateString(intlLocale())} ${time}`;
}

/** «2 ч 15 мин»; пустая строка — клиент ответа не ждёт. */
export function waitingText(row: RecordFull, now: Date = new Date()): string {
  const since = waitingSince(row, now);
  return since ? formatReaction(reactionSeconds(since, now)) : '';
}

/**
 * В общих списках сначала идут ближайшие сроки ответа. Сервер сортирует
 * до разбивки на страницы. В рабочих очередях дополнительно учитываем
 * ожидание клиента в каждой из двух групп — с просрочкой и без неё.
 */
export function ticketDefaultSort(typeKey: string, filter: FilterConditions | undefined): SortState | null {
  if (typeKey !== 'ticket' || filter?.statusState === 'done') return null;
  if (filter?.statusState === 'open' && !filter.slaOverdue && (filter.unassigned || filter.mine || filter.clientWaiting)) {
    return { key: 'waiting', dir: 'asc' };
  }
  return { key: 'answerBy', dir: 'asc' };
}

/** Сохраняет порядок ожидания внутри групп. Выбранную вручную сортировку не меняем. */
export function overdueTicketsFirst(rows: RecordFull[], now: Date): RecordFull[] {
  const overdue: RecordFull[] = [];
  const other: RecordFull[] = [];
  for (const row of rows) {
    if (ticketDeadline(row, now)?.tone === 'overdue') overdue.push(row);
    else other.push(row);
  }
  return overdue.length ? overdue.concat(other) : rows;
}

/** Подписи каналов, как их пишет сервер в data.channel (channels/inbound.ts, CHANNEL_LABEL). */
const CHANNEL_ALIASES: Readonly<Record<string, CommunicationChannel>> = {
  'e-mail': 'email',
  почта: 'email',
  звонок: 'phone',
  call: 'phone',
};

export type TicketSupportLine = 'l1' | 'l2';

/** Линия техподдержки обращения (по умолчанию 1-я линия). */
export function ticketSupportLine(data: Record<string, unknown> | null | undefined): TicketSupportLine {
  const raw = data?.support_line;
  return typeof raw === 'string' && raw.trim().toLowerCase() === 'l2' ? 'l2' : 'l1';
}

/**
 * Канал обращения для значка в строке (AVA-61416). Ключ лежит в
 * data.channelKey; у обращений, заведённых до него, — только подпись в
 * data.channel («Telegram», «E-mail», «Телефон»). Незнакомое — null: значок
 * не рисуем, а не угадываем.
 */
export function ticketChannelOf(data: Record<string, unknown> | null | undefined): CommunicationChannel | null {
  for (const raw of [data?.channelKey, data?.channel]) {
    if (typeof raw !== 'string') continue;
    const value = raw.trim().toLowerCase();
    const byKey = COMMUNICATION_CHANNELS.find((item) => item.key === value || item.label.toLowerCase() === value);
    if (byKey) return byKey.key;
    if (CHANNEL_ALIASES[value]) return CHANNEL_ALIASES[value]!;
  }
  return null;
}

const MINUTE_MS = 60_000;

/** «3 ч», «2 дн», «40 мин» — одной крупной единицей: в колонке 140 px место есть только на неё. */
function roughDuration(ms: number): string {
  const minutes = Math.floor(ms / MINUTE_MS);
  if (minutes < 60) return t('{v0} мин', { v0: minutes });
  if (minutes < 24 * 60) return t('{v0} ч', { v0: Math.floor(minutes / 60) });
  return t('{v0} дн', { v0: Math.floor(minutes / (24 * 60)) });
}

export interface TicketDeadline { text: string; tone: 'overdue' | 'soon' | 'normal' | 'paused' }

export const DEADLINE_TONE: Readonly<Record<TicketDeadline['tone'], string>> = {
  overdue: 'font-medium text-destructive',
  soon: 'font-medium text-status-warning-fg',
  normal: '',
  paused: 'font-medium text-muted-foreground',
};

/**
 * Срок ответа остатком (AVA-61419): «через 25 мин», «просрочен 2 дн».
 * Голая дата «20.11.2026 16:35» заставляла сверяться с часами, а предупреждения
 * «скоро срок» в списке не было вовсе. Жёлтым — с момента предупреждения,
 * который считает сервер (records.sla_warning_at, по умолчанию за 15 минут до
 * срока); не настроено — не красим, порог не выдумываем. Точная дата остаётся
 * во всплывающей подсказке. У закрытого обращения срока ответа уже нет;
 * у обращения на паузе SLA («Ждёт клиента») показываем «На паузе».
 */
export function ticketDeadline(row: RecordFull, now: Date = new Date()): TicketDeadline | null {
  if (row.objectTypeKey !== 'ticket') return null;
  if (CLOSED_TICKET_STATUSES.has(row.statusKey ?? '')) return null;
  if (isTicketSlaPaused(row)) return { text: t('На паузе'), tone: 'paused' };
  if (!row.slaDeadlineAt) return null;
  const deadline = new Date(row.slaDeadlineAt).getTime();
  if (Number.isNaN(deadline)) return null;
  const left = deadline - now.getTime();
  if (left <= 0) {
    return { text: -left < MINUTE_MS ? t('срок истёк') : t('просрочен {v0}', { v0: roughDuration(-left) }), tone: 'overdue' };
  }
  const warning = row.slaWarningAt ? new Date(row.slaWarningAt).getTime() : Number.NaN;
  const soon = !Number.isNaN(warning) && now.getTime() >= warning;
  return { text: left < MINUTE_MS ? t('через минуту') : t('через {v0}', { v0: roughDuration(left) }), tone: soon ? 'soon' : 'normal' };
}
