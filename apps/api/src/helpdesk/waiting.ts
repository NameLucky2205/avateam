/**
 * «Клиент ждёт ответа»: в обращении есть входящее сообщение клиента, после
 * которого оператор ещё не ответил ему (исходящее сообщение в канал).
 *
 * Было: в списке обращений не видно, где последнее слово за клиентом, — оператор
 * открывал карточки подряд. Стало: время первого неотвеченного сообщения в
 * выдаче (clientWaitingSince) и поле фильтра clientWaiting для пресета «Ждут нашего ответа».
 * Внутренние комментарии ответом клиенту не считаются.
 *
 * Исходящее, которое клиенту заведомо не ушло (письмо с ошибкой отправки,
 * ответ сценария с sent=false), ответом тоже не считается — delivery.ts.
 */
import { undeliveredSql } from './delivery.js';

/** Ответ клиенту в ленте: исходящее, не удалённое и не провалившееся. */
const ANSWER = (a: string): string => `${a}.direction = 'out' AND NOT ${a}.is_deleted AND NOT ${undeliveredSql(a)}`;

/** Есть ли неотвеченное входящее у записи r (для WHERE). */
export const CLIENT_WAITING_EXISTS = `EXISTS (
  SELECT 1 FROM record_actions wa
   WHERE wa.record_id = r.id AND wa.direction = 'in' AND NOT wa.is_deleted
     AND NOT EXISTS (SELECT 1 FROM record_actions wo
                      WHERE wo.record_id = r.id AND ${ANSWER('wo')}
                        AND wo.created_at >= wa.created_at))`;

/** С какого момента клиент ждёт: первое входящее после последнего ответа. */
export const CLIENT_WAITING_SINCE = `(
  SELECT min(wa.created_at) FROM record_actions wa
   WHERE wa.record_id = r.id AND wa.direction = 'in' AND NOT wa.is_deleted
     AND wa.created_at > COALESCE((SELECT max(wo.created_at) FROM record_actions wo
                                    WHERE wo.record_id = r.id AND ${ANSWER('wo')}),
                                  '-infinity'::timestamptz))`;
