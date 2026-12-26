/**
 * Отправитель линии по тем же условиям, что у externalSenderByMailbox.
 * Даже для Microsoft Graph воркер сначала разрешает связанного отправителя
 * и выбирает первый привязанный к нему IMAP. Токены и пароли здесь не нужны.
 */
export const SUPPORT_REPLY_FROM = `
  FROM email_imap_accounts a
  JOIN email_external_accounts e
    ON e.id=a.smtp_account_id AND e.account_id=a.account_id AND e.user_id=a.user_id
   AND btrim(e.smtp_host)<>''
   AND a.id=(SELECT x.id FROM email_imap_accounts x WHERE x.smtp_account_id=e.id ORDER BY x.id LIMIT 1)
  JOIN LATERAL (
    SELECT mb.id FROM email_mailboxes mb WHERE mb.account_id=a.account_id AND mb.user_id=a.user_id
    ORDER BY (mb.id=a.mailbox_id) DESC, mb.id LIMIT 1
  ) mailbox ON TRUE
  WHERE a.support_line`;
