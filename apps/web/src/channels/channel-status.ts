// Состояние каналов для журнала и «Настройки → Каналы» (GitLab #296).
//
// Сервер отдаёт факты без секретов (health.ts, status.ts); здесь — слова для
// точки у кнопки канала и строки внимания администратора. Запрос к серверу —
// в channel-bots.ts: этот модуль чистый, без http, и тестируется без DOM.
import type { ChannelStatusSummary, CommunicationChannel } from '@avateam/shared';
import { intlLocale, t, tp } from '@/i18n';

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

/** Что именно подключено: боты, ящики или АТС. */
function pointsLabel(channel: CommunicationChannel, points: number): string {
  if (channel === 'phone') return t('АТС подключена');
  if (channel === 'email') return `${points} ${tp(points, ['ящик', 'ящика', 'ящиков'], ['mailbox', 'mailboxes'])}`;
  if (channel === 'whatsapp') return `${points} ${tp(points, ['интеграция', 'интеграции', 'интеграций'], ['integration', 'integrations'])}`;
  return `${points} ${tp(points, ['бот', 'бота', 'ботов'], ['bot', 'bots'])}`;
}

function lastInboundLabel(channel: CommunicationChannel, iso: string | null): string {
  const noun = channel === 'phone' ? t('звонок') : t('сообщение');
  if (!iso) return channel === 'phone' ? t('звонков ещё не было') : t('сообщений ещё не было');
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return t('последнее {v0}: время неизвестно', { v0: noun });
  const when = date.toLocaleString(intlLocale(), { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  return `${channel === 'phone' ? t('последний') : t('последнее')} ${noun} ${when}`;
}

function mailIssues({ points, mailSync }: ChannelStatusSummary): string {
  if (!mailSync) return '';
  if (!points) return t('нет включённых ящиков');
  const { failed, stale, unchecked } = mailSync;
  return [
    failed ? t('ошибка приёма у {v0} из {v1}', { v0: failed, v1: points }) : '',
    stale ? t('больше суток без успешного опроса у {v0} из {v1}', { v0: stale, v1: points }) : '',
    unchecked ? t('ещё нет успешного опроса у {v0} из {v1}', { v0: unchecked, v1: points }) : '',
  ].filter(Boolean).join(', ');
}

function mailHint(status: ChannelStatusSummary): string {
  const { points, mailSync, lastInboundAt } = status;
  if (!points) return mailIssues(status);
  const latest = mailSync?.latestSuccessAt && new Date(mailSync.latestSuccessAt);
  const when = latest && Number.isFinite(latest.getTime())
    ? latest.toLocaleString(intlLocale(), { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    : '';
  return [
    pointsLabel('email', points), mailIssues(status),
    when
      ? (points > 1 ? t('последний успешный опрос среди всех ящиков {v0}', { v0: when }) : t('последний успешный опрос {v0}', { v0: when }))
      : '',
    lastInboundAt ? t('{v0} в журнале', { v0: lastInboundLabel('email', lastInboundAt) }) : t('в журнале нет входящих писем'),
    mailSync?.failed ? t('подробности у владельца в «Моя почта → Ящики»') : '',
  ].filter(Boolean).join(' · ');
}

/** Подсказка одной строкой: «Telegram: 1 бот, последнее сообщение 23.11.2026, 14:40». */
export function channelStateHint(status: ChannelStatusSummary): string {
  const label = t(status.label);
  if (status.channel === 'email' && status.mailSync && status.state !== 'disconnected') return `${label} — ${mailHint(status)}`;
  if (status.state === 'error' && status.lastError) return t('{v0}: ошибка — {v1}', { v0: label, v1: status.lastError });
  if (status.state !== 'connected') return t('{v0}: не подключён', { v0: label });
  return `${label}: ${pointsLabel(status.channel, status.points)}, ${lastInboundLabel(status.channel, status.lastInboundAt)}`;
}

/** Строка для администратора под фильтром: кто не подключён и где ошибка; пусто — всё в порядке. */
export function channelAttention(statuses: readonly ChannelStatusSummary[]): string {
  const off = statuses.filter((s) => s.state === 'disconnected').map((s) => t(s.label));
  const mail = statuses.find((s) => s.channel === 'email' && s.mailSync && s.state !== 'disconnected');
  const issues = mail && mailIssues(mail);
  const broken = statuses.filter((s) => s.state === 'error' && s !== mail).map((s) => `${t(s.label)} — ${s.lastError || t('ошибка платформы')}`);
  const parts = [
    off.length ? t('Не подключены: {v0}.', { v0: off.join(', ') }) : '',
    broken.length ? t('Ошибка: {v0}.', { v0: broken.join('; ') }) : '',
    mail && issues ? `${t(mail.label)} — ${issues}.` : '',
  ].filter(Boolean);
  return parts.join(' ');
}
