/**
 * Файлы клиентов из мессенджеров → вложения обращения.
 *
 * Приём (inbound.ts) кладёт в channel_file_queue, какие файлы пришли и откуда
 * их взять; здесь воркер их скачивает и сохраняет (record_attachments,
 * source='channel'). Скачивание — не в вебхуке: платформа ждёт ответа секунды,
 * а файл бывает на десятки мегабайт и медленным.
 *
 * Безопасность: только https (в тестах — локальный http), предел размера и
 * времени, не больше трёх перенаправлений и тоже только на https. Ссылка
 * Telegram на файл содержит токен бота — в журнал не пишем ни её, ни текст
 * ошибки платформы, только вид сбоя.
 */
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { Agent, request as httpsRequest } from 'node:https';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { bypassQuery, pool, runWithAccount } from '../../db.js';
import { sanitizeUploadedAttachmentMime } from '../../files/attachment-mime.js';
import { putFile } from '../../files/storage.js';
import { log } from '../../logger.js';
import { isPublicAddress, parsePublicHttpUrl } from '../../security/outbound-http.js';
import { MAX_TRUSTED_CA } from './max-tls.js';
import { botToken } from './store.js';
import type { ChannelFile } from './updates.js';

const lg = log('channel-files');

export const MAX_FILE_BYTES = 25 * 1024 * 1024;
const TIMEOUT_MS = 60_000;
const MAX_REDIRECTS = 3;
const MAX_ATTEMPTS = 5;
const BATCH = 10;

const maxAgent = new Agent({ ca: [...MAX_TRUSTED_CA] });
const tgBase = (): string => process.env.TELEGRAM_API_BASE || 'https://api.telegram.org';

interface Downloaded { data: Buffer; mime: string | null }

function allowed(url: URL): boolean {
  return url.protocol === 'https:' || (process.env.NODE_ENV === 'test' && url.protocol === 'http:');
}

function allowTestLoopback(hostname: string): boolean {
  return process.env.NODE_ENV === 'test'
    && process.env.AVATEAM_TEST_ALLOW_PRIVATE_HTTP !== '0'
    && (hostname === '127.0.0.1' || hostname === '::1');
}

/**
 * Валидация URL и DNS перед скачиванием (и на каждом редиректе): запрещает
 * частные/локальные IP, cloud metadata (169.254.169.254) и DNS rebinding.
 */
async function resolveSafeFileTarget(raw: string): Promise<{ url: URL; address: string; family: number }> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw Object.assign(new Error('некорректная ссылка'), { code: 'BAD_URL' });
  }
  if (!allowed(url) || url.username || url.password) {
    throw Object.assign(new Error('ссылка не https'), { code: 'BAD_URL' });
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const testLoopback = allowTestLoopback(host);
  if (!testLoopback) {
    try {
      parsePublicHttpUrl(url.href);
    } catch (err) {
      throw Object.assign(err instanceof Error ? err : new Error('запрещённый адрес'), { code: 'BAD_URL' });
    }
  }
  const ipFamily = isIP(host);
  const addresses = ipFamily ? [{ address: host, family: ipFamily }] : await lookup(host, { all: true });
  if (!addresses.length || (!testLoopback && addresses.some((entry) => !isPublicAddress(entry.address)))) {
    throw Object.assign(new Error('адрес файла не является публичным'), { code: 'BAD_URL' });
  }
  const chosen = addresses[0]!;
  return { url, address: chosen.address, family: chosen.family };
}

function readCapped(res: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    res.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > limit) { res.destroy(); reject(Object.assign(new Error('файл больше предела'), { code: 'TOO_BIG' })); }
      else chunks.push(chunk);
    });
    res.on('end', () => resolve(Buffer.concat(chunks)));
    res.on('error', reject);
  });
}

/** Скачать файл: https, публичный IP (и на редиректах), предел размера и времени, до трёх перенаправлений. */
export async function downloadFile(raw: string, opts: { trustMax?: boolean } = {}, hops = 0): Promise<Downloaded> {
  const { url, address, family } = await resolveSafeFileTarget(raw);
  const res = await new Promise<IncomingMessage>((resolve, reject) => {
    const options = {
      method: 'GET',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      family,
      lookup: (_hostname: string, _opts: unknown, cb: (err: NodeJS.ErrnoException | null, addr: string, fam: number) => void) =>
        cb(null, address, family),
      ...(opts.trustMax ? { agent: maxAgent } : { agent: false }),
    };
    const req = url.protocol === 'https:' ? httpsRequest(url, options, resolve) : httpRequest(url, options, resolve);
    req.on('error', reject);
    req.end();
  });
  const status = res.statusCode ?? 0;
  if (status >= 300 && status < 400 && res.headers.location && hops < MAX_REDIRECTS) {
    res.resume();
    return downloadFile(new URL(res.headers.location, url).href, opts, hops + 1);
  }
  if (status !== 200) { res.resume(); throw Object.assign(new Error(`HTTP ${status}`), { code: `HTTP_${status}` }); }
  const declared = Number(res.headers['content-length'] ?? 0);
  if (declared > MAX_FILE_BYTES) { res.destroy(); throw Object.assign(new Error('файл больше предела'), { code: 'TOO_BIG' }); }
  const mime = typeof res.headers['content-type'] === 'string' ? res.headers['content-type'].split(';')[0]!.trim() : null;
  return { data: await readCapped(res, MAX_FILE_BYTES), mime };
}

/** Откуда качать: у Telegram ссылку даёт getFile, у MAX и Wazzup — ссылка в сообщении. */
async function sourceUrl(channel: string, botId: number | null, file: ChannelFile): Promise<string> {
  if (channel !== 'telegram') return file.ref;
  const bot = botId == null ? null : await botToken(botId);
  if (!bot) throw Object.assign(new Error('бот удалён'), { code: 'NO_BOT' });
  const res = await fetch(`${tgBase()}/bot${bot.token}/getFile?file_id=${encodeURIComponent(file.ref)}`,
    { signal: AbortSignal.timeout(TIMEOUT_MS) });
  const body = await res.json().catch(() => null) as { ok?: boolean; result?: { file_path?: string } } | null;
  const path = body?.ok ? body.result?.file_path : undefined;
  if (!path) throw Object.assign(new Error('Telegram не отдал файл'), { code: `TG_${res.status}` });
  return `${tgBase()}/file/bot${bot.token}/${path}`;
}

const EXT: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3',
  'video/mp4': 'mp4', 'application/pdf': 'pdf',
};
const KIND_NAME: Record<ChannelFile['kind'], string> = { photo: 'фото', file: 'файл', video: 'видео', audio: 'аудио', voice: 'голосовое' };

export function fileName(file: ChannelFile, mime: string | null, actionId: number, index: number): string {
  if (file.name) return file.name;
  const ext = EXT[file.mime ?? mime ?? ''];
  return `${KIND_NAME[file.kind]}-${actionId}-${index + 1}${ext ? `.${ext}` : ''}`;
}

interface QueueRow {
  id: number; accountId: number; recordId: number; actionId: number; botId: number | null;
  channel: string; fileIndex: number; file: ChannelFile; attempts: number;
}

async function saveOne(row: QueueRow): Promise<void> {
  const got = await downloadFile(await sourceUrl(row.channel, row.botId, row.file), { trustMax: row.channel === 'max' });
  const stored = await putFile(got.data);
  const safeMime = sanitizeUploadedAttachmentMime(row.file.mime ?? got.mime, got.data);
  const name = fileName({ ...row.file, mime: safeMime ?? undefined }, safeMime, row.actionId, row.fileIndex);
  const externalId = `${row.actionId}:${row.fileIndex}`;
  const inserted = (await pool.query(
    `INSERT INTO record_attachments (account_id, record_id, filename, mime_type, size_bytes, storage_key, sha256, source, external_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'channel', $8)
     ON CONFLICT (record_id, source, external_id) WHERE external_id IS NOT NULL DO UPDATE SET filename = EXCLUDED.filename
     RETURNING id`,
    [row.accountId, row.recordId, name, safeMime, stored.size, stored.storageKey, stored.sha256, externalId]
  )).rows[0] as { id: number };
  await pool.query(
    `UPDATE channel_file_queue SET status = 'saved', attachment_id = $2, last_error = NULL WHERE id = $1`, [row.id, inserted.id]);
  await pool.query(
    `UPDATE record_actions SET payload = jsonb_set(payload, ARRAY['files', $2::text, 'attachmentId'], to_jsonb($3::bigint))
      WHERE id = $1 AND jsonb_typeof(payload->'files') = 'array'`, [row.actionId, String(row.fileIndex), inserted.id]);
}

/**
 * Попытка не удалась: следующая — позже, после MAX_ATTEMPTS — отказ.
 *
 * Было (аудит 16.10.2026): после последней попытки очередь помечала файл
 * 'failed', а лента об этом не знала — файл вечно «загружался» с крутилкой.
 * Стало: отказ записывается и в ленту (payload.files[i].failed) — карточка
 * пишет «не удалось скачать».
 */
async function failOne(row: QueueRow, err: unknown): Promise<void> {
  const attempts = row.attempts + 1;
  const kind = String((err as { code?: unknown })?.code ?? (err as Error)?.name ?? 'ERROR').slice(0, 40);
  await pool.query(
    `UPDATE channel_file_queue
        SET attempts = $2, last_error = $3,
            status = CASE WHEN $2 >= $4 THEN 'failed' ELSE 'pending' END,
            next_try_at = now() + make_interval(mins => $2 * 5)
      WHERE id = $1`, [row.id, attempts, kind, MAX_ATTEMPTS]);
  if (attempts >= MAX_ATTEMPTS) {
    await pool.query(
      `UPDATE record_actions SET payload = jsonb_set(payload, ARRAY['files', $2::text, 'failed'], 'true'::jsonb)
        WHERE id = $1 AND jsonb_typeof(payload->'files'->$3::int) = 'object'`,
      [row.actionId, String(row.fileIndex), row.fileIndex]);
  }
  lg.warn({ queueId: row.id, recordId: row.recordId, channel: row.channel, failure: kind, attempts }, 'файл клиента не сохранён');
}

/**
 * Сколько держать захваченный файл за этим проходом: дольше, чем самый
 * медленный проход (BATCH файлов по TIMEOUT_MS на getFile и на скачивание).
 * Упал процесс посреди прохода — через это время файл подхватит следующий.
 */
const LEASE_MINUTES = Math.ceil((BATCH * 2 * TIMEOUT_MS) / 60_000) + 5;

/**
 * Захватить до BATCH готовых к скачиванию файлов: строки сразу получают
 * next_try_at в будущем, и второй проход (свой или другого процесса) их уже не
 * видит. SKIP LOCKED — чтобы два одновременных захвата не ждали друг друга.
 */
async function claimDue(): Promise<QueueRow[]> {
  const rows = (await bypassQuery(
    `UPDATE channel_file_queue q SET next_try_at = now() + make_interval(mins => $2)
      WHERE q.id IN (SELECT id FROM channel_file_queue WHERE status = 'pending' AND next_try_at <= now()
                      ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED)
      RETURNING q.id, q.account_id AS "accountId", q.record_id AS "recordId", q.action_id AS "actionId",
                q.bot_id AS "botId", q.channel, q.file_index AS "fileIndex", q.file, q.attempts`,
    [BATCH, LEASE_MINUTES]
  )).rows as QueueRow[];
  return rows.sort((a, b) => Number(a.id) - Number(b.id));
}

/** Идёт ли проход в этом процессе. */
let ticking = false;

/**
 * Один проход: до BATCH файлов, каждый в контексте своего аккаунта.
 *
 * Было (аудит 16.10.2026): воркер звал проход по таймеру (worker.ts), не
 * дожидаясь предыдущего; медленное скачивание (до минуты на файл) — и второй
 * проход брал те же строки: файл качался дважды, а попытки считались вдвое.
 * Стало: пока проход идёт, следующий сразу выходит, а строки захватываются
 * арендой (claimDue) — и от второго процесса тоже.
 */
export async function channelFilesTick(): Promise<number> {
  if (ticking) return 0;
  ticking = true;
  try {
    let saved = 0;
    for (const row of await claimDue()) {
      await runWithAccount(Number(row.accountId), async () => {
        try { await saveOne(row); saved += 1; } catch (err) { await failOne(row, err); }
      });
    }
    return saved;
  } finally {
    ticking = false;
  }
}
