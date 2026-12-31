/**
 * Хранилище ботов мессенджеров (channel_bots).
 *
 * Токен хранится зашифрованным и наружу не отдаётся никогда: в интерфейс уходят
 * только имя, ник и состояние. Секрет вебхука хранится хешем — сверяем секрет
 * из заголовка (Telegram, MAX) или из адреса (Wazzup), а сам секрет знает
 * только платформа.
 *
 * Всё, кроме botForWebhook, работает в контексте аккаунта (RLS). Вебхук
 * приходит без сессии, поэтому бота по id ищет bypass, а обработка идёт в
 * runWithAccount аккаунта бота.
 */
import { createHash } from 'node:crypto';
import { bypassQuery, pool, tx } from '../../db.js';
import { accountId } from '../../metamodel.js';
import { decryptSecret, encryptSecret } from '../../security/crypto.js';
import { safeEqual } from '../../security/inbound-guard.js';
import type { BotIdentity } from './bot-api.js';
import type { BotChannel } from './updates.js';

export interface ChannelBot {
  id: number;
  channel: BotChannel;
  username: string;
  title: string;
  teamId: number | null;
  projectId: number | null;
  assigneeIds: number[];
  greeting: string;
  isActive: boolean;
  connected: boolean;
  connectedAt: string | null;
  lastError: string;
}

export interface WebhookBot {
  id: number;
  accountId: number;
  channel: BotChannel;
  secretHash: string;
  isActive: boolean;
  teamId: number | null;
  projectId: number | null;
  assigneeIds: number[];
  greeting: string;
}

/** Куда попадают новые обращения бота — как шаблон задачи у бота в Планфиксе. */
export interface BotRouting { teamId: number | null; projectId: number | null; assigneeIds: number[] }

// Массив bigint драйвер отдаёт строками (['7']); через jsonb приходят числа.
const COLUMNS = `id, channel, username, title, team_id AS "teamId", project_id AS "projectId",
  to_jsonb(assignee_ids) AS "assigneeIds", greeting, is_active AS "isActive",
  connected_at IS NOT NULL AS connected, connected_at AS "connectedAt", last_error AS "lastError"`;

const fail = (status: number, message: string): Error => Object.assign(new Error(message), { status });

export const hashSecret = (secret: string): string => createHash('sha256').update(secret).digest('hex');

/** Совпадает ли секрет из заголовка с хешем подключения. Пустое — не совпадает. */
export function secretMatches(provided: string, stored: string): boolean {
  return Boolean(provided && stored) && safeEqual(hashSecret(provided), stored);
}

export async function listBots(): Promise<ChannelBot[]> {
  return (await pool.query(`SELECT ${COLUMNS} FROM channel_bots ORDER BY channel, title, id`)).rows as ChannelBot[];
}

export async function getBot(id: number): Promise<ChannelBot | null> {
  return ((await pool.query(`SELECT ${COLUMNS} FROM channel_bots WHERE id=$1`, [id])).rows[0] as ChannelBot | undefined) ?? null;
}

/** Команда, проект и исполнители — своего аккаунта: ссылки проверяем до записи. */
export async function assertRouting(r: Partial<BotRouting>): Promise<void> {
  const acc = await accountId();
  if (r.teamId != null && !(await pool.query('SELECT 1 FROM teams WHERE id=$1 AND account_id=$2', [r.teamId, acc])).rowCount) {
    throw fail(400, 'Команда не найдена');
  }
  if (r.projectId != null && !(await pool.query(
    `SELECT 1 FROM records r JOIN object_types ot ON ot.id = r.object_type_id
      WHERE r.id=$1 AND r.account_id=$2 AND ot.key='project' AND r.deleted_at IS NULL`, [r.projectId, acc]
  )).rowCount) {
    throw fail(400, 'Проект не найден');
  }
  const ids = [...new Set(r.assigneeIds ?? [])];
  if (ids.length) {
    const found = (await pool.query(
      `SELECT count(*)::int AS n FROM users WHERE id = ANY($1::bigint[]) AND account_id=$2 AND status='active'`, [ids, acc]
    )).rows[0] as { n: number };
    if (found.n !== ids.length) throw fail(400, 'Оператор линии не найден или заблокирован');
  }
}

export async function createBot(input: {
  channel: BotChannel; token: string; identity: BotIdentity; greeting: string;
} & BotRouting): Promise<ChannelBot> {
  await assertRouting(input);
  const result = await pool.query(
    `INSERT INTO channel_bots (account_id, channel, external_id, username, title, token_enc, team_id, project_id, assignee_ids, greeting)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     ON CONFLICT (account_id, channel, external_id) DO NOTHING
     RETURNING ${COLUMNS}`,
    [await accountId(), input.channel, input.identity.externalId, input.identity.username, input.identity.title,
      encryptSecret(input.token), input.teamId, input.projectId, [...new Set(input.assigneeIds)], input.greeting]
  );
  const bot = result.rows[0] as ChannelBot | undefined;
  if (!bot) throw fail(409, 'Этот бот уже добавлен');
  return bot;
}

export async function updateBot(
  id: number, patch: Partial<BotRouting> & { greeting?: string; isActive?: boolean }
): Promise<ChannelBot | null> {
  await assertRouting(patch);
  const result = await pool.query(
    `UPDATE channel_bots SET
       team_id      = CASE WHEN $2 THEN $3::bigint ELSE team_id END,
       project_id   = CASE WHEN $4 THEN $5::bigint ELSE project_id END,
       assignee_ids = COALESCE($6::bigint[], assignee_ids),
       greeting     = COALESCE($7, greeting),
       is_active    = COALESCE($8, is_active),
       updated_at   = now()
     WHERE id=$1 RETURNING ${COLUMNS}`,
    [id, patch.teamId !== undefined, patch.teamId ?? null, patch.projectId !== undefined, patch.projectId ?? null,
      patch.assigneeIds ? [...new Set(patch.assigneeIds)] : null, patch.greeting ?? null, patch.isActive ?? null]
  );
  return (result.rows[0] as ChannelBot | undefined) ?? null;
}

export async function deleteBot(id: number): Promise<boolean> {
  return ((await pool.query('DELETE FROM channel_bots WHERE id=$1', [id])).rowCount ?? 0) > 0;
}

/** Снимок токена и метаданных бота для отката при сбое переподключения или обновления. */
export interface BotTokenSnapshot {
  tokenEnc: string;
  externalId: string;
  username: string;
  title: string;
}

/** Разбить external_id Wazzup («ch-a,ch-b») на список channelId. */
export function wazzupChannelIds(externalId: string): string[] {
  return externalId.split(',').map((s) => s.trim()).filter(Boolean);
}

/** Текущий external_id бота (для проверки смены ключа Wazzup). */
export async function externalIdOf(id: number): Promise<string> {
  const acc = await accountId();
  const row = (await pool.query('SELECT external_id FROM channel_bots WHERE id=$1 AND account_id=$2', [id, acc])).rows[0] as
    { external_id: string } | undefined;
  return row?.external_id ?? '';
}

/** Прочитать снимок токена и идентичности бота перед заменой (для отката). */
export async function tokenSnapshotOf(id: number): Promise<BotTokenSnapshot | null> {
  const acc = await accountId();
  const row = (await pool.query<{
    token_enc: string; external_id: string; username: string; title: string;
  }>(
    'SELECT token_enc, external_id, username, title FROM channel_bots WHERE id=$1 AND account_id=$2',
    [id, acc],
  )).rows[0];
  return row ? { tokenEnc: row.token_enc, externalId: row.external_id, username: row.username, title: row.title } : null;
}

/** Откатить токен и идентичность бота к ранее сохранённому снимку. */
export async function restoreTokenSnapshot(id: number, snapshot: BotTokenSnapshot): Promise<void> {
  const acc = await accountId();
  await pool.query(
    `UPDATE channel_bots
        SET token_enc=$2, external_id=$3, username=$4, title=$5, updated_at=now()
      WHERE id=$1 AND account_id=$6`,
    [id, snapshot.tokenEnc, snapshot.externalId, snapshot.username, snapshot.title, acc],
  );
}

/**
 * Новый токен того же бота; false — токен принадлежит другому боту.
 *
 * У Telegram и MAX external_id — неизменный id бота на платформе, сверяем строго.
 * У Wazzup (WhatsApp) стабильного id аккаунта в API нет, и external_id хранит
 * список текущих channelId: при добавлении/удалении номера он меняется (#723).
 * В этом режиме проверка пересечения и обновление идут в одной транзакции под
 * блокировкой FOR UPDATE всех WhatsApp-ботов аккаунта, чтобы параллельные вызовы
 * не создали пересекающихся channelId.
 */
export async function replaceToken(
  id: number,
  token: string,
  identity: BotIdentity,
  opts: { allowExternalIdUpdate?: boolean } = {},
): Promise<boolean> {
  const acc = await accountId();
  if (!opts.allowExternalIdUpdate) {
    const result = await pool.query(
      `UPDATE channel_bots SET token_enc=$3, username=$4, title=$5, last_error='', updated_at=now()
        WHERE id=$1 AND account_id=$6 AND external_id=$2`,
      [id, identity.externalId, encryptSecret(token), identity.username, identity.title, acc]
    );
    return (result.rowCount ?? 0) > 0;
  }
  const newChannels = wazzupChannelIds(identity.externalId);
  if (!newChannels.length) return false;
  const encrypted = encryptSecret(token);
  try {
    return await tx(async (client) => {
      await client.query(
        `SELECT id FROM channel_bots
          WHERE account_id = $1 AND channel = 'whatsapp'
          ORDER BY id
          FOR UPDATE`,
        [acc],
      );
      const conflict = await client.query(
        `SELECT 1 FROM channel_bots
          WHERE id <> $1 AND account_id = $4 AND channel = 'whatsapp'
            AND (
              btrim(external_id) = btrim($2)
              OR regexp_split_to_array(btrim(external_id), '\\s*,\\s*') && $3::text[]
            )
          LIMIT 1`,
        [id, identity.externalId, newChannels, acc]
      );
      if ((conflict.rowCount ?? 0) > 0) return false;
      const result = await client.query(
        `UPDATE channel_bots SET external_id=$2, token_enc=$3, username=$4, title=$5, last_error='', updated_at=now()
          WHERE id=$1 AND account_id=$6 AND channel='whatsapp'`,
        [id, identity.externalId, encrypted, identity.username, identity.title, acc]
      );
      return (result.rowCount ?? 0) > 0;
    });
  } catch (err: unknown) {
    if ((err as { code?: string })?.code === '23505') return false;
    throw err;
  }
}

/** Удалить отметки о принятых событиях старше days дней: повтор доставки у платформ — часы. */
export async function purgeSeenEvents(days: number): Promise<number> {
  const result = await bypassQuery(`DELETE FROM channel_inbound_seen WHERE seen_at < now() - make_interval(days => $1)`, [days]);
  return result.rowCount ?? 0;
}

/** Токен бота для вызова платформы. Только на сервере, наружу не уходит. */
export async function botToken(id: number): Promise<{ channel: BotChannel; token: string } | null> {
  const row = (await pool.query('SELECT channel, token_enc FROM channel_bots WHERE id=$1', [id])).rows[0] as
    { channel: BotChannel; token_enc: string } | undefined;
  return row ? { channel: row.channel, token: decryptSecret(row.token_enc) } : null;
}

/** Текущий хеш секрета — чтобы вернуть его, если новое подключение не удалось. */
export async function secretHashOf(id: number): Promise<string> {
  const row = (await pool.query('SELECT secret_hash FROM channel_bots WHERE id=$1', [id])).rows[0] as { secret_hash: string } | undefined;
  return row?.secret_hash ?? '';
}

/** Записать хеш нового секрета; возвращает его — чтобы откат знал, что откатывать. */
export async function setSecretHash(id: number, secret: string): Promise<string> {
  const hash = hashSecret(secret);
  await pool.query(`UPDATE channel_bots SET secret_hash=$2, updated_at=now() WHERE id=$1`, [id, hash]);
  return hash;
}

/** Вернуть прежний хеш, только если сейчас стоит наш (expected): чужую правку не затираем. */
export async function restoreSecretHash(id: number, previous: string, expected: string): Promise<void> {
  await pool.query(`UPDATE channel_bots SET secret_hash=$2, updated_at=now() WHERE id=$1 AND secret_hash=$3`, [id, previous, expected]);
}

export async function markConnected(id: number): Promise<void> {
  await pool.query(`UPDATE channel_bots SET connected_at=now(), last_error='', updated_at=now() WHERE id=$1`, [id]);
}

export async function markDisconnected(id: number): Promise<void> {
  await pool.query(`UPDATE channel_bots SET secret_hash='', connected_at=NULL, updated_at=now() WHERE id=$1`, [id]);
}

export async function markError(id: number, message: string): Promise<void> {
  await pool.query(`UPDATE channel_bots SET last_error=$2, updated_at=now() WHERE id=$1`, [id, message.slice(0, 500)]);
}

/** Бот для входящего вебхука — без контекста аккаунта, поэтому через bypass. */
export async function botForWebhook(id: number): Promise<WebhookBot | null> {
  const row = (await bypassQuery(
    `SELECT id, account_id AS "accountId", channel, secret_hash AS "secretHash", is_active AS "isActive",
            team_id AS "teamId", project_id AS "projectId", to_jsonb(assignee_ids) AS "assigneeIds", greeting
       FROM channel_bots WHERE id=$1`,
    [id]
  )).rows[0] as WebhookBot | undefined;
  return row ?? null;
}
