/**
 * Доставка ответа клиенту: «в очереди», «отправлено», «ошибка».
 *
 * Было (аудит 16.10.2026): ответ письмом из карточки обращения сразу ложился в
 * ленту исходящим (channels/bots/reply.ts), хотя письмо только вставало в
 * «Исходящие» ящика поддержки. Не ушло (SMTP, токен ящика) — ошибка оставалась
 * в email_messages.send_error, которую из обращения не видно, а само обращение
 * уходило из «Ждут нашего ответа» (waiting.ts) — клиент ждал ответа, которого не было.
 *
 * Стало: исходящее действие помнит письмо (payload.messageId = email_messages.id),
 * лента показывает его состояние, а ответом клиенту не считается исходящее,
 * которое заведомо не ушло: письмо с ошибкой отправки или снятое из
 * «Исходящих» неотправленным, ответ сценария с sent=false. Письмо, которое
 * ещё ждёт отправки без ошибки, ответом считается: воркер шлёт его за секунды,
 * и прятать обращение в «Ждут нашего ответа» на эти секунды незачем.
 *
 * Состояние вычисляется при чтении, а не пишется в ленту: отправку делает
 * общий воркер почты (email/model.ts), и ему незачем знать про обращения.
 */

/** id письма из payload действия `a` (или NULL, если там не число). */
const mailIdOf = (a: string): string =>
  `CASE WHEN ${a}.payload->>'messageId' ~ '^[0-9]{1,18}$' THEN (${a}.payload->>'messageId')::bigint END`;

/** Письмо действия `a` клиенту не ушло: ошибка отправки или снято из «Исходящих» неотправленным. */
const mailFailed = (a: string): string =>
  `EXISTS (SELECT 1 FROM email_messages em WHERE em.id = ${mailIdOf(a)} AND em.sent_at IS NULL
             AND (em.send_error IS NOT NULL OR em.folder <> 'outbox'))`;

/**
 * Исходящее действие `a` клиенту заведомо не доставлено (для WHERE). Всегда
 * TRUE или FALSE, не NULL: под NOT значение NULL выбросило бы и обычные ответы.
 */
export function undeliveredSql(a: string): string {
  return `(COALESCE(${a}.payload->>'sent', '') = 'false'
           OR (COALESCE(${a}.channel, '') = 'email' AND ${mailFailed(a)}))`;
}

export type Delivery = 'queued' | 'sent' | 'failed';

/**
 * Состояние доставки исходящего действия `a` для ленты; NULL — не ответ
 * клиенту или состояние неизвестно (мессенджер отвечает сразу или с ошибкой).
 */
export function deliverySql(a: string): string {
  return `CASE
    WHEN ${a}.direction IS DISTINCT FROM 'out' THEN NULL
    WHEN ${a}.payload->>'sent' = 'false' THEN 'failed'
    WHEN ${a}.channel = 'email' AND ${mailIdOf(a)} IS NOT NULL THEN (
      SELECT CASE WHEN em.sent_at IS NOT NULL THEN 'sent'
                  WHEN em.folder = 'outbox' AND em.send_error IS NULL THEN 'queued'
                  ELSE 'failed' END
        FROM email_messages em WHERE em.id = ${mailIdOf(a)})
  END`;
}
