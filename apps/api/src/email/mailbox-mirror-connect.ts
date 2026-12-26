/**
 * Администратор подключает ящик сотрудника и сразу его смотрит.
 *
 * «Просмотр ящиков» (mailbox-mirrors.ts) показывал только то, что сотрудник
 * подключил в ERP сам. Владелец 31.10.2026: «должна быть функциональность
 * любого ящика добавления» — ящик, которого в ERP нет, администратор
 * подключает сам: адрес, пароль и чей ящик.
 *
 * Ящик заводится на сотрудника, как если бы тот подключил его сам: письма
 * ложатся в его почту, а не в почту администратора (иначе чужая переписка
 * смешалась бы с личной). Отправка не настраивается — для просмотра она не
 * нужна. Уже подключённый адрес второй раз не заводится: второй приём того же
 * ящика удвоил бы письма — просто добавляем просмотр.
 *
 * IMAP-сервер, если его не указали, берём у подключённого ящика того же
 * домена: у всех ящиков одного корпоративного домена он общий.
 */
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { log } from '../logger.js';
import { createImapAccount, syncRowById } from './imap-accounts.js';
import { syncAccountLocked, verifyImap } from './imap-ingest.js';
import { auditMailboxAccess, type MailboxAuditContext } from './mailbox-audit.js';
import { addMailboxMirror, assertMirrorAdmin, type MirrorViewer } from './mailbox-mirrors.js';

const lg = log('mailbox-connect');

export interface ImapServerHint {
  imapHost: string;
  imapPort: number;
  useSsl: boolean;
}

export interface ConnectMailboxInput {
  /** Сотрудник, чей это ящик: письма ложатся в его почту. */
  ownerId: number;
  email: string;
  password: string;
  /** Не указан — берётся у подключённого ящика того же домена. */
  imapHost?: string;
  imapPort?: number;
  useSsl?: boolean;
}

export interface ConnectMailboxResult {
  mirrorId: number;
  sourceId: number;
  /** false — адрес уже был подключён, добавлен только просмотр. */
  created: boolean;
}

function fail(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}

function domainOf(email: string): string {
  return email.slice(email.lastIndexOf('@') + 1).toLowerCase();
}

/** IMAP-сервер ящика того же домена, уже подключённого в аккаунте; null — таких нет. */
export async function imapServerHint(viewer: MirrorViewer, email: string): Promise<ImapServerHint | null> {
  await assertMirrorAdmin(viewer);
  const row = (await pool.query(
    `SELECT imap_host AS "imapHost", imap_port AS "imapPort", use_ssl AS "useSsl"
       FROM email_imap_accounts
      WHERE account_id=$1 AND lower(split_part(imap_user,'@',2))=$2 AND auth_type='password'
      ORDER BY last_sync_at DESC NULLS LAST, id DESC LIMIT 1`,
    [await accountId(), domainOf(email)],
  )).rows[0] as ImapServerHint | undefined;
  return row ?? null;
}

export async function connectMailboxForViewing(
  viewer: MirrorViewer, input: ConnectMailboxInput, audit?: MailboxAuditContext,
): Promise<ConnectMailboxResult> {
  await assertMirrorAdmin(viewer);
  const acc = await accountId();
  const email = input.email.trim().toLowerCase();

  const owner = (await pool.query(
    'SELECT id FROM users WHERE account_id=$1 AND id=$2', [acc, input.ownerId],
  )).rows[0];
  if (!owner) fail(404, 'Сотрудник не найден');

  const existing = (await pool.query(
    'SELECT id FROM email_imap_accounts WHERE account_id=$1 AND lower(imap_user)=$2 ORDER BY id LIMIT 1',
    [acc, email],
  )).rows[0] as { id: number } | undefined;
  if (existing) {
    const mirror = await addMailboxMirror(viewer, Number(existing.id), audit);
    return { mirrorId: Number(mirror.id), sourceId: Number(existing.id), created: false };
  }

  const server: ImapServerHint | null = input.imapHost
    ? { imapHost: input.imapHost.trim(), imapPort: input.imapPort ?? 993, useSsl: input.useSsl !== false }
    : await imapServerHint(viewer, email);
  if (!server) fail(400, `Укажите IMAP-сервер: ящиков домена ${domainOf(email)} в ERP ещё нет`);

  // Сначала проверка входа: неверный пароль не должен оставить подключение,
  // которое потом каждые несколько минут пишет ошибку в журнал.
  try {
    await verifyImap({ host: server.imapHost, port: server.imapPort, secure: server.useSsl, user: email, pass: input.password });
  } catch (e) {
    fail(400, `IMAP: ${(e as Error).message}`);
  }

  const created = await createImapAccount({ userId: input.ownerId, role: 'member' }, {
    imapHost: server.imapHost, imapPort: server.imapPort, useSsl: server.useSsl,
    imapUser: email, imapPass: input.password,
  });
  await auditMailboxAccess(viewer.userId, 'mailbox_mirror_connected', { sourceId: created.id }, audit);
  const mirror = await addMailboxMirror(viewer, created.id, audit);
  void firstSync(created.id);
  return { mirrorId: Number(mirror.id), sourceId: created.id, created: true };
}

/** Первый приём сразу, а не на следующем круге фонового опроса. */
async function firstSync(sourceId: number): Promise<void> {
  try {
    const row = await syncRowById(sourceId);
    if (row) await syncAccountLocked(row);
  } catch (err) {
    lg.warn({ err, sourceId }, 'первый приём подключённого администратором ящика не прошёл — повторит фоновый опрос');
  }
}
