// Гейт входящих вебхуков (/api/inbound/*). Сейчас эти маршруты публичны и НЕ
// аутентифицированы: адрес записи предсказуем ({typeKey}-{id}@domain), поэтому кто
// угодно мог писать в ленту любой записи или заводить фейковые контакты. Вводим
// общий секрет: конфигурируется в URL вебхука как ?secret=… (так его пришлёт любая
// платформа — Telegram/Meta/MAX/почтовый шлюз) либо заголовком X-Webhook-Secret.
import type { Request, Response, NextFunction } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { t } from '@avateam/shared';

const IS_PROD = process.env.NODE_ENV === 'production';
let warnedMissing = false;

/** Сравнение строк за постоянное время (защита от timing-атак на секрет). */
export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

/**
 * Middleware защиты входящих вебхуков. Секрет — из env INBOUND_WEBHOOK_SECRET.
 *   • секрет задан → требуем совпадения в X-Webhook-Secret или ?secret= (иначе 401);
 *     query-вариант нужен платформам без кастомных заголовков; из логов приложения
 *     он вырезается из журнала (security/log-redact.ts — и из url, и из query), в nginx на проде
 *     access-лог для /api/inbound должен быть без query;
 *   • секрет НЕ задан → в production отклоняем (503, fail-closed: открытый вебхук =
 *     уязвимость), в dev пропускаем с однократным предупреждением.
 */
export function inboundGuard(req: Request, res: Response, next: NextFunction): void {
  const secret = (process.env.INBOUND_WEBHOOK_SECRET || '').trim();
  if (!secret) {
    if (IS_PROD) {
      res.status(503).json({ error: t('Входящие вебхуки не настроены: задайте INBOUND_WEBHOOK_SECRET') });
      return;
    }
    if (!warnedMissing) {
      warnedMissing = true;
      console.warn('[inbound] INBOUND_WEBHOOK_SECRET не задан — вебхуки открыты (только для dev)');
    }
    next();
    return;
  }
  const headerVal = req.get('x-webhook-secret') || '';
  const queryVal = typeof req.query.secret === 'string' ? req.query.secret : '';
  const provided = (headerVal || queryVal).trim();
  if (provided && safeEqual(provided, secret)) {
    next();
    return;
  }
  res.status(401).json({ error: t('Неверный секрет вебхука') });
}
