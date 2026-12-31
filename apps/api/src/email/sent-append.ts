// Копия отправленного из ERP — в «Отправленные» почтового сервера (IMAP APPEND).
//
// Зачем (#60721): письмо, ушедшее из ERP по SMTP, в Outlook и на телефоне
// не видно — Beget и большинство хостингов копию в «Отправленные» не кладут.
// Gmail и Microsoft кладут её сами, поэтому это отдельная галочка ящика
// (append_sent, 0145), по умолчанию выключенная: иначе у них копий было бы две.
//
// Копия собирается из тех же параметров и с тем же Message-ID, что ушли по
// SMTP: когда приём «Отправленных» дойдёт до неё, уникальный индекс
// (mailbox_id, message_id) узнает в ней уже отправленное письмо.

import { ImapFlow } from 'imapflow';
import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import { log } from '../logger.js';
import { assertPublicHost } from '../security/outbound-http.js';
import { syncRowById, type ImapSyncRow } from './imap-accounts.js';
import { detectSentFolder } from './imap-sent.js';
import { accessTokenFor } from './mail-oauth.js';
import { toNodemailerMessage, type MailSendOpts } from './provider.js';

const lg = log('mail-sent');
const IMAP_APPEND_TIMEOUTS = { connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 60_000 } as const;

/** Письмо целиком (RFC 822) — каким оно ушло, с Bcc: это наша копия. */
export async function composeSentCopy(opts: MailSendOpts & { messageId: string }): Promise<Buffer> {
  const node = new MailComposer(toNodemailerMessage(opts)).compile();
  node.keepBcc = true;
  return node.build();
}

/** Куда класть копию: выбранная папка или найденная по \Sent / имени. */
async function sentFolderOf(client: ImapFlow, row: ImapSyncRow): Promise<string | null> {
  if (row.sentFolder) return row.sentFolder;
  return detectSentFolder(await client.list(), [row.folder, row.spamFolder ?? '']);
}

/**
 * Положить копию письма в «Отправленные» сервера, если у ящика это включено.
 * Возвращает true — копия положена, false — не просили. Бросает при ошибке:
 * вызывающий пишет её в журнал, письмо к этому моменту уже ушло.
 */
export async function appendToServerSent(
  imapAccountId: number, opts: MailSendOpts & { messageId: string },
): Promise<boolean> {
  const row = await syncRowById(imapAccountId);
  if (!row || !row.appendSent || row.sentFolder === '') return false;
  const raw = await composeSentCopy(opts);
  const auth = row.authType === 'oauth'
    ? { user: row.imapUser, accessToken: await accessTokenFor(row.id) }
    : { user: row.imapUser, pass: row.imapPass };
  await assertPublicHost(row.imapHost, { allowSyntheticTestDomain: true });
  const client = new ImapFlow({
    host: row.imapHost,
    port: row.imapPort,
    secure: row.useSsl,
    auth,
    ...IMAP_APPEND_TIMEOUTS,
    logger: false,
  });
  client.on('error', () => { /* ошибки операций ловит await-цепочка ниже */ });
  await client.connect();
  try {
    const folder = await sentFolderOf(client, row);
    if (!folder) throw new Error('папка «Отправленные» на сервере не найдена');
    await client.append(folder, raw, ['\\Seen'], new Date());
    lg.info({ imapAccountId, folder }, 'копия отправленного положена в «Отправленные» сервера');
    return true;
  } finally {
    await client.logout().catch(() => { /* соединение закрываем в любом случае */ });
  }
}
