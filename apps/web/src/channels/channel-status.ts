// Состояние каналов для журнала и «Настройки → Каналы» (GitLab #296).
//
// Сервер отдаёт факты без секретов (health.ts, status.ts); здесь — слова для
// точки у кнопки канала и строки внимания администратора. Запрос к серверу —
// в channel-bots.ts: этот модуль чистый, без http, и тестируется без DOM.
import type { ChannelStatusSummary, CommunicationChannel } from '@avateam/shared';
import { pluralRu } from '../lib/format';

export type { ChannelStatusSummary } from '@avateam/shared';

export type ChannelStateTone = 'ok' | 'off' | 'error' | 'warning';

type StatusLight = Pick<ChannelStatusSummary, 'state'> & Partial<Pick<ChannelStatusSummary, 'channel' | 'mailSync' | 'points'>>;

export function channelStateTone(status: StatusLight): ChannelStateTone {
  if (status.channel === 'email' && status.mailSync && status.state !== 'disconnected') {
    const { failed, stale, unchecked } = status.mailSync;
    if (!status.points) return 'off';
    if (failed === status.points) return 'error';
    if (failed || stale || unchecked) return 'warning';
  }
  if (status.state === 'error') return 'error';
  return status.state === 'connected' ? 'ok' : 'off';
}

/** Класс точки состояния у кнопки канала. */
export const CHANNEL_TONE_CLASS: Readonly<Record<ChannelStateTone, string>> = {
  ok: 'bg-[var(--success)]',
  off: 'bg-muted-foreground/40',
  error: 'bg-destructive',
  warning: 'bg-status-warning-icon',
};

function plural(n: number, one: string, few: string, many: string): string {
  return `${n} ${pluralRu(n, one, few, many)}`;
}

/** Что именно подключено: боты, ящики или АТС. */
function pointsLabel(channel: CommunicationChannel, points: number): string {
  if (channel === 'phone') return 'АТС подключена';
  if (channel === 'email') return plural(points, 'ящик', 'ящика', 'ящиков');
  if (channel === 'whatsapp') return plural(points, 'интеграция', 'интеграции', 'интеграций');
  return plural(points, 'бот', 'бота', 'ботов');
}

function lastInboundLabel(channel: CommunicationChannel, iso: string | null): string {
  const noun = channel === 'phone' ? 'звонок' : 'сообщение';
  if (!iso) return channel === 'phone' ? 'звонков ещё не было' : 'сообщений ещё не было';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return `последнее ${noun}: время неизвестно`;
  const when = date.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  return `${channel === 'phone' ? 'последний' : 'последнее'} ${noun} ${when}`;
}

function mailIssues({ points, mailSync }: ChannelStatusSummary): string {
  if (!mailSync) return '';
  if (!points) return 'нет включённых ящиков';
  const { failed, stale, unchecked } = mailSync;
  return [
    failed ? `ошибка приёма у ${failed} из ${points}` : '',
    stale ? `больше суток без успешного опроса у ${stale} из ${points}` : '',
    unchecked ? `ещё нет успешного опроса у ${unchecked} из ${points}` : '',
  ].filter(Boolean).join(', ');
}

function mailHint(status: ChannelStatusSummary): string {
  const { points, mailSync, lastInboundAt } = status;
  if (!points) return mailIssues(status);
  const latest = mailSync?.latestSuccessAt && new Date(mailSync.latestSuccessAt);
  const when = latest && Number.isFinite(latest.getTime())
    ? latest.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    : '';
  return [
    pointsLabel('email', points), mailIssues(status),
    when ? `последний успешный опрос${points > 1 ? ' среди всех ящиков' : ''} ${when}` : '',
    lastInboundAt ? `${lastInboundLabel('email', lastInboundAt)} в журнале` : 'в журнале нет входящих писем',
    mailSync?.failed ? 'подробности у владельца в «Моя почта → Ящики»' : '',
  ].filter(Boolean).join(' · ');
}

/** Подсказка одной строкой: «Telegram: 1 бот, последнее сообщение 23.11.2026, 14:40». */
export function channelStateHint(status: ChannelStatusSummary): string {
  if (status.channel === 'email' && status.mailSync && status.state !== 'disconnected') return `${status.label} — ${mailHint(status)}`;
  if (status.state === 'error' && status.lastError) return `${status.label}: ошибка — ${status.lastError}`;
  if (status.state !== 'connected') return `${status.label}: не подключён`;
  return `${status.label}: ${pointsLabel(status.channel, status.points)}, ${lastInboundLabel(status.channel, status.lastInboundAt)}`;
}

/** Строка для администратора под фильтром: кто не подключён и где ошибка; пусто — всё в порядке. */
export function channelAttention(statuses: readonly ChannelStatusSummary[]): string {
  const off = statuses.filter((s) => s.state === 'disconnected').map((s) => s.label);
  const mail = statuses.find((s) => s.channel === 'email' && s.mailSync && s.state !== 'disconnected');
  const issues = mail && mailIssues(mail);
  const broken = statuses.filter((s) => s.state === 'error' && s !== mail).map((s) => `${s.label} — ${s.lastError || 'ошибка платформы'}`);
  const parts = [
    off.length ? `Не подключены: ${off.join(', ')}.` : '',
    broken.length ? `Ошибка: ${broken.join('; ')}.` : '',
    mail && issues ? `${mail.label} — ${issues}.` : '',
  ].filter(Boolean);
  return parts.join(' ');
}
