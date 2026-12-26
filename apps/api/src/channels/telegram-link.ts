import { randomInt } from 'node:crypto';
import { pool, tx } from '../db.js';
import { accountId } from '../metamodel.js';
import { sendTelegram } from './telegram.js';
import { log } from '../logger.js';

/**
 * Привязка Telegram-чата к пользователю AVATEAM: одноразовый код вместо OAuth
 * (у Telegram Bot API нет обратного адреса для колбэка — только исходящий чат).
 *
 * Поток: пользователь жмёт «Привязать Telegram» в Настройках → createTelegramLinkCode
 * генерирует короткий код на CODE_TTL_MINUTES → пользователь пишет боту этот код →
 * вебхук (server.ts: POST /api/inbound/telegram/webhook) пропускает текст через
 * tryRedeemTelegramLinkCode ДО обычного омниканального ingestInbound — код не
 * должен превратиться в обращение клиента в ленте случайной задачи.
 */

const lg = log('telegram-link');

const CODE_LENGTH = 6;
const CODE_TTL_MINUTES = 15;
// Без 0/O/1/I — на глаз в Telegram-чате их легко спутать при ручном наборе.
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_PATTERN = /^[A-Z0-9]{4,12}$/;

function generateCode(): string {
  let out = '';
  for (let i = 0; i < CODE_LENGTH; i++) out += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return out;
}

export interface TelegramLinkCode {
  code: string;
  expiresAt: string;
}

export interface TelegramLinkStatus {
  linked: boolean;
}

/**
 * Сгенерировать код привязки для пользователя (Настройки → Каналы). Действует
 * CODE_TTL_MINUTES минут; повторный вызов затирает прежний код (это отмена
 * старого запроса, а не накопление активных кодов).
 */
export async function createTelegramLinkCode(userId: number): Promise<TelegramLinkCode> {
  const code = generateCode();
  const row = (await pool.query(
    `UPDATE users
        SET telegram_link_code = $2,
            telegram_link_code_expires_at = now() + make_interval(mins => $3)
      WHERE id = $1
      RETURNING telegram_link_code_expires_at AS "expiresAt"`,
    [userId, code, CODE_TTL_MINUTES]
  )).rows[0] as { expiresAt: string } | undefined;
  if (!row) throw Object.assign(new Error('Пользователь не найден'), { status: 404 });
  return { code, expiresAt: row.expiresAt };
}

/** Отвязать Telegram от пользователя (кнопка «Отвязать» в Настройках). */
export async function unlinkTelegram(userId: number): Promise<void> {
  await pool.query(
    `UPDATE users
        SET telegram_chat_id = NULL, telegram_link_code = NULL, telegram_link_code_expires_at = NULL
      WHERE id = $1`,
    [userId]
  );
}

/** Привязан ли Telegram у пользователя — для отображения статуса в Настройках. */
export async function telegramLinkStatus(userId: number): Promise<TelegramLinkStatus> {
  const row = (await pool.query(
    'SELECT telegram_chat_id AS "chatId" FROM users WHERE id = $1',
    [userId]
  )).rows[0] as { chatId: string | null } | undefined;
  return { linked: !!row?.chatId };
}

/**
 * Погасить код привязки, присланный ботом (текст входящего сообщения Telegram).
 *
 * Найден и не просрочен → привязывает chatId к пользователю (одноразово, код
 * сразу очищается) и отвечает подтверждением в тот же чат. Возвращает false для
 * ЛЮБОГО текста, что не похож на код, не найден или просрочен — это не ошибка,
 * это просто «не код», и вызывающая сторона (server.ts) должна пропустить
 * сообщение дальше в обычный омниканальный ingestInbound.
 *
 * account = accountId() (единственный аккаунт вне HTTP-контекста, как и весь
 * остальной инбаунд Telegram — см. metamodel.ts:accountId и channels/inbound.ts).
 */
export async function tryRedeemTelegramLinkCode(text: string, chatId: string): Promise<boolean> {
  const code = text.trim().toUpperCase();
  if (!CODE_PATTERN.test(code)) return false;

  const acc = await accountId();
  const target = (await pool.query(
    `SELECT id, name FROM users
      WHERE account_id = $1 AND telegram_link_code = $2 AND telegram_link_code_expires_at > now()`,
    [acc, code]
  )).rows[0] as { id: number; name: string } | undefined;
  if (!target) return false;

  await tx(async (c) => {
    // Если этот чат уже был привязан к ДРУГОМУ пользователю — переносим
    // привязку, а не падаем на уникальном индексе: один Telegram-аккаунт может
    // привязаться заново (сменил AVATEAM-логин, ошибся в первый раз и т.п.).
    await c.query(
      'UPDATE users SET telegram_chat_id = NULL WHERE account_id = $1 AND telegram_chat_id = $2 AND id <> $3',
      [acc, chatId, target.id]
    );
    await c.query(
      `UPDATE users
          SET telegram_chat_id = $2, telegram_link_code = NULL, telegram_link_code_expires_at = NULL
        WHERE id = $1`,
      [target.id, chatId]
    );
  });

  lg.info({ userId: target.id }, 'telegram chat linked');
  await sendTelegram(chatId, `Готово! Telegram привязан к аккаунту «${target.name}» в Team ERP — уведомления теперь приходят сюда.`);
  return true;
}
