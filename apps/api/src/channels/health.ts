/**
 * Здоровье каналов по данным аккаунта: сколько точек приёма подключено, какие
 * ошибки запомнили платформы и когда было последнее входящее (GitLab #296).
 *
 * Было: «Telegram 0» в фильтре журнала полтора месяца не говорил, что бот
 * вовсе не подключён, а отказ «Telegram не отвечает» видел только администратор
 * в момент нажатия. Здесь — факты для всех, кто видит журнал. Секретов нет:
 * ошибки ботов пишутся без токенов (bot-api.ts); ошибка почты заменяется общей
 * фразой — в тексте IMAP бывают хост, IP и логин ящика, а журнал видит не только
 * администратор.
 */
import type { ChannelStatusSummary } from '@avateam/shared';
import { currentAccountId, pool } from '../db.js';
import { CHANNELS, type Channel } from './inbound.js';

export interface ChannelHealth {
  /** Подключённых и включённых точек: ботов, ящиков. */
  points: number;
  mailSync?: ChannelStatusSummary['mailSync'];
  /** Ошибки платформ у включённых точек, без повторов. */
  errors: readonly string[];
  /** Последнее входящее событие канала в лентах записей аккаунта. */
  lastInboundAt: string | null;
}

export type ChannelHealthMap = Partial<Record<Channel, Partial<ChannelHealth>>>;

/** Сколько символов ошибки отдаём: подсказка, а не журнал. */
const ERROR_MAX = 200;
/** Ошибка почты для всех: сам текст IMAP (хост, логин) — только владельцу ящика в «Моя почта → Ящики». */
export const MAIL_ERROR_PUBLIC = 'ящик не отвечает — подробности у владельца ящика в «Моя почта → Ящики»';

const EMPTY: ChannelHealth = { points: 0, errors: [], lastInboundAt: null };

function merge(map: ChannelHealthMap, channel: Channel, patch: Partial<ChannelHealth>): ChannelHealthMap {
  return { ...map, [channel]: { ...EMPTY, ...map[channel], ...patch } };
}

const trimErrors = (errors: unknown): string[] => (Array.isArray(errors) ? errors : [])
  .filter((e): e is string => typeof e === 'string' && e.trim() !== '')
  .map((e) => e.slice(0, ERROR_MAX));

const isoOf = (value: unknown): string | null => {
  const date = value instanceof Date ? value : typeof value === 'string' ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date.toISOString() : null;
};

/**
 * Боты мессенджеров: channel_bots закрыта RLS по аккаунту. Ошибка берётся
 * только у подключённых ботов: отключение (markDisconnected) last_error не
 * чистит, и старая ошибка неподключённого бота красила бы канал в «ошибку».
 */
async function botHealth(): Promise<Array<{ channel: Channel; points: number; errors: string[] }>> {
  const { rows } = await pool.query(
    `SELECT channel,
            count(*) FILTER (WHERE connected_at IS NOT NULL AND is_active)::int AS points,
            coalesce(array_agg(DISTINCT last_error) FILTER (WHERE is_active AND connected_at IS NOT NULL AND last_error <> ''), '{}') AS errors
       FROM channel_bots GROUP BY channel`,
  );
  return (rows as Array<{ channel: Channel; points: number; errors: unknown }>)
    .map((r) => ({ channel: r.channel, points: Number(r.points) || 0, errors: trimErrors(r.errors) }));
}

/** Сутки без успешного опроса — порог предупреждения в «Моя почта → Ящики». */
async function mailHealth(accountId: number): Promise<Omit<ChannelHealth, 'lastInboundAt'>> {
  const { rows } = await pool.query(
    `SELECT count(*)::int AS points,
            count(*) FILTER (WHERE coalesce(last_error, '') <> '')::int AS broken,
            count(*) FILTER (WHERE coalesce(last_error, '') = '' AND last_success_at IS NULL)::int AS unchecked,
            count(*) FILTER (WHERE coalesce(last_error, '') = '' AND last_success_at < now() - interval '24 hours')::int AS stale,
            max(last_success_at) AS latest
       FROM email_imap_accounts WHERE account_id = $1 AND enabled`,
    [accountId],
  );
  const row = rows[0];
  const failed = Number(row?.broken) || 0;
  return {
    points: Number(row?.points) || 0, errors: failed > 0 ? [MAIL_ERROR_PUBLIC] : [],
    mailSync: {
      failed, stale: Number(row?.stale) || 0, unchecked: Number(row?.unchecked) || 0,
      latestSuccessAt: isoOf(row?.latest),
    },
  };
}

/**
 * Последнее входящее по каналу — из лент записей аккаунта. На канал — один
 * проход с конца индекса 0284 (channel, created_at DESC) до первой записи
 * своего аккаунта: max() с GROUP BY читал бы все входящие ленты целиком.
 */
async function lastInbound(accountId: number): Promise<Array<{ channel: Channel; last: string | null }>> {
  const { rows } = await pool.query(
    `SELECT c.channel,
            (SELECT a.created_at
               FROM record_actions a JOIN records r ON r.id = a.record_id
              WHERE a.channel = c.channel AND a.direction = 'in' AND r.account_id = $1
              ORDER BY a.created_at DESC
              LIMIT 1) AS last
       FROM unnest($2::text[]) AS c(channel)`,
    [accountId, [...CHANNELS]],
  );
  return (rows as Array<{ channel: Channel; last: unknown }>).map((r) => ({ channel: r.channel, last: isoOf(r.last) }));
}

/** Здоровье всех каналов аккаунта; без контекста аккаунта — пусто, базу не трогаем. */
export async function collectChannelHealth(): Promise<ChannelHealthMap> {
  const accountId = currentAccountId();
  if (accountId == null) return {};
  const [bots, mail, inbound] = await Promise.all([botHealth(), mailHealth(accountId), lastInbound(accountId)]);
  let map: ChannelHealthMap = {};
  for (const bot of bots) map = merge(map, bot.channel, { points: bot.points, errors: bot.errors });
  map = merge(map, 'email', mail);
  for (const row of inbound) map = merge(map, row.channel, { lastInboundAt: row.last });
  return map;
}
