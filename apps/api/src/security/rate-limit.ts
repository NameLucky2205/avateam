import { rateLimit, type RateLimitRequestHandler } from 'express-rate-limit';

// Фабрика rate-limiter'ов (express-rate-limit) для публичных чувствительных роутов:
// ограничивает число запросов с одного IP за окно — защита от брутфорса и абьюза.
// Ключ по умолчанию — req.ip; за реверс-прокси корректность IP обеспечивает
// app.set('trust proxy', …) в server.ts (см. TRUST_PROXY), поэтому лимит считается
// по реальному клиентскому адресу, а не по IP прокси.

/**
 * Создать limiter: не более `max` запросов с одного IP за окно `windowMs` (мс).
 * При превышении — HTTP 429 с JSON `{ error }`. Отдаёт заголовки RateLimit-* (RFC).
 *
 * @param windowMs размер окна в миллисекундах
 * @param max      максимум запросов с одного IP за окно
 */
export function makeLimiter(windowMs: number, max: number): RateLimitRequestHandler {
  return rateLimit({
    windowMs,
    limit: max, // v8: опция называется `limit` (прежняя `max` устарела)
    standardHeaders: true, // заголовки RateLimit-* (draft-стандарт)
    legacyHeaders: false, // без устаревших X-RateLimit-*
    message: { error: 'Слишком много запросов, попробуйте позже' },
  });
}
