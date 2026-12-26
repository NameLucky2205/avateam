/**
 * Лента общения контрагента (GitLab #293): фильтр по каналу и сотруднику,
 * разбивка по дням. Чистые функции — порядок строк задаёт сервер.
 */
import type { CommunicationLink, ContactHistoryAction, ContactHistoryItem, LinkHistoryEntry, MailParty } from '../api';
import { communicationDayLabel } from '../channels/communication-view';
import { channelMeta } from './record-detail';
import { i18n, intlLocale, t } from '@/i18n';

/** 'talk' — всё общение (письма, сообщения, звонки); 'all' — ещё записи и служебные события. */
export type FeedChannel = 'talk' | 'all' | string;
export interface FeedFilter { channel: FeedChannel; userId: number | null }
export interface FeedOption<T> { key: T; label: string; count: number }
export interface FeedDayGroup { key: string; label: string; items: ContactHistoryItem[] }

const isTalk = (item: ContactHistoryItem): item is ContactHistoryAction => item.kind === 'action' && !!item.channel;

/** Каналы, которые есть в ленте, с числом событий — в порядке убывания. */
export function feedChannels(items: readonly ContactHistoryItem[]): FeedOption<string>[] {
  const counts = new Map<string, number>();
  for (const item of items) if (isTalk(item)) counts.set(item.channel!, (counts.get(item.channel!) ?? 0) + 1);
  return [...counts.entries()]
    .map(([key, count]) => ({ key, label: channelMeta(key).label, count }))
    .sort((l, r) => r.count - l.count || l.label.localeCompare(r.label, intlLocale()));
}

/** Сотрудники, участвовавшие в общении, по алфавиту. */
export function feedEmployees(items: readonly ContactHistoryItem[]): FeedOption<number>[] {
  const people = new Map<number, FeedOption<number>>();
  for (const item of items) {
    if (!isTalk(item) || item.userId == null) continue;
    const seen = people.get(item.userId);
    people.set(item.userId, { key: item.userId, label: seen?.label || item.userName || t('Сотрудник №{v0}', { v0: item.userId }), count: (seen?.count ?? 0) + 1 });
  }
  return [...people.values()].sort((l, r) => l.label.localeCompare(r.label, intlLocale()));
}

export function filterFeed(items: readonly ContactHistoryItem[], filter: FeedFilter): ContactHistoryItem[] {
  return items.filter(item => {
    if (filter.channel !== 'all' && !isTalk(item)) return false;
    if (filter.channel !== 'all' && filter.channel !== 'talk' && (item as ContactHistoryAction).channel !== filter.channel) return false;
    // Фильтр по сотруднику оставляет только его общение: запись без автора ему не принадлежит.
    if (filter.userId != null && !(item.kind === 'action' && item.userId === filter.userId)) return false;
    return true;
  });
}

const pad = (n: number): string => String(n).padStart(2, '0');

/** Подряд идущие события одного дня — одна группа; порядок не меняется. */
export function groupFeedByDay(items: readonly ContactHistoryItem[], now: Date = new Date()): FeedDayGroup[] {
  return items.reduce<FeedDayGroup[]>((groups, item) => {
    const date = new Date(item.createdAt);
    const valid = !Number.isNaN(date.getTime());
    const day = valid ? `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` : 'unknown';
    const last = groups.at(-1);
    if (last && last.key === day) return [...groups.slice(0, -1), { ...last, items: [...last.items, item] }];
    return [...groups, { key: day, label: valid ? communicationDayLabel(date, now) : t('Дата неизвестна'), items: [item] }];
  }, []);
}

export function partyLabel(party: MailParty): string {
  return party.name ? `${party.name} <${party.email}>` : party.email;
}

/** «Кто кому» одной строкой: участники письма без повторов адресов. */
export function mailParticipants(item: Pick<ContactHistoryAction, 'fromName' | 'fromEmail' | 'to' | 'cc'>): { from: string; to: string; cc: string } {
  return {
    from: item.fromEmail ? partyLabel({ name: item.fromName ?? null, email: item.fromEmail }) : '',
    to: (item.to ?? []).map(partyLabel).join(', '),
    cc: (item.cc ?? []).map(partyLabel).join(', '),
  };
}

export function fileSizeLabel(bytes: number | null): string {
  if (bytes == null) return '';
  if (bytes < 1024) return t('{v0} Б', { v0: bytes });
  if (bytes < 1024 * 1024) return t('{v0} КБ', { v0: Math.round(bytes / 1024) });
  return t('{v0} МБ', { v0: (bytes / 1024 / 1024).toFixed(1).replace('.', ',') });
}

// ── Привязка общения к договору или сделке (GitLab #292) ──

const LINK_TARGET_LABELS: Record<string, string> = { contract: i18n('Договор'), deal: i18n('Сделка') };
export function linkTargetLabel(typeKey: string | null): string {
  const label = typeKey ? LINK_TARGET_LABELS[typeKey] : null;
  return label ? t(label) : t('Запись');
}

export interface LinkChip {
  /** Подпись записи-цели; пусто, когда открыть нечего. */
  label: string;
  /** Подпись кнопки, открывающей выбор. */
  action: string;
  hint: string;
  buttonClass: string;
}

const MUTED = 'bg-muted text-muted-foreground hover:text-foreground';

/** Что написать в строке ленты: привязано, «уточнить» или «привязать». */
export function linkChip(link: CommunicationLink | null): LinkChip {
  if (!link) return { label: '', action: t('привязать'), hint: t('Привязать к договору или сделке'), buttonClass: MUTED };
  if (link.state === 'unclear') {
    return {
      label: '', action: t('уточнить'),
      hint: t('У клиента несколько действующих договоров или сделок — выберите, к чему относится это общение'),
      buttonClass: 'bg-status-warning-bg text-status-warning-fg',
    };
  }
  const who = link.rule === 'manual' ? t('привязал(а) {v0}', { v0: link.decidedByName ?? t('сотрудник') })
    : link.rule === 'thread' ? t('привязано как продолжение переписки') : t('привязано автоматически: кандидат был один');
  if (link.hidden || link.recordId == null) {
    return { label: '', action: t('привязано к недоступной вам записи'), hint: t('{v0}. Нажмите, чтобы выбрать другую', { v0: who }), buttonClass: MUTED };
  }
  return {
    label: `${linkTargetLabel(link.recordTypeKey)}: ${link.recordTitle || t('без названия')}`,
    action: t('изменить'), hint: t('{v0}. Нажмите, чтобы привязать к другой записи', { v0: who }), buttonClass: MUTED,
  };
}

/** Строка истории привязки: кто и что решил. */
export function linkHistoryLine(entry: LinkHistoryEntry): string {
  const who = entry.rule === 'manual' ? (entry.decidedByName ?? t('сотрудник')) : entry.rule === 'thread' ? t('правило (продолжение переписки)') : t('правило');
  if (entry.state === 'unclear') {
    if (entry.rule !== 'manual') return t('{v0}: кандидатов несколько — «уточнить»', { v0: who });
    return entry.fromTitle
      ? t('{v0}: привязка снята с «{v1}»', { v0: who, v1: entry.fromTitle })
      : t('{v0}: привязка снята', { v0: who });
  }
  const to = entry.toTitle ? `«${entry.toTitle}»` : t('недоступной вам записи');
  return entry.fromTitle ? t('{v0}: с «{v1}» на {v2}', { v0: who, v1: entry.fromTitle, v2: to }) : t('{v0}: привязано к {v1}', { v0: who, v1: to });
}

/** Событие общения, у которого бывает привязка: письмо, сообщение, звонок. */
export function isLinkable(item: ContactHistoryItem): item is ContactHistoryAction {
  return item.kind === 'action' && item.link !== undefined;
}
