import cors from 'cors';
import type { Express } from 'express';
import { captureRostelecomBody } from '../channels/rostelecom.js';
import { captureRawBody } from '../git/webhook.js';
import { bugCaptureExternalRouter } from '../routes/bug-capture-routes.js';
import { jsonBody } from '../security/json-body.js';

/**
 * Лимит JSON-тела для POST /api/mcp: вложения attach_file до 5 МБ в base64
 * (~6,67 МБ, с переносами строк до ~7,1 МБ) плюс конверт JSON-RPC (#736).
 * Поднимается точечно только для POST /api/mcp, не для остальных маршрутов API.
 */
export const MCP_JSON_BODY_LIMIT = 8 * 1024 * 1024;

/** Порядок важен. Общий CORS завершает OPTIONS, а тело запроса читается один раз. */
export function installRequestParsers(app: Express, webOrigins: string[]): void {
  // Только OPTIONS и POST /api/bug-capture/external имеют свой CORS, токен и лимит.
  app.use('/api', bugCaptureExternalRouter);
  app.use(cors({ origin: webOrigins.length > 0 ? webOrigins : false }));
  // Ограничиваем вебхуки до проверки секрета. Подписи проверяются по исходным байтам.
  app.use('/api/inbound/bot', jsonBody({ limit: 256 * 1024 }));
  app.use('/api/inbound/gitlab', jsonBody({ limit: 5 * 1024 * 1024, verify: captureRawBody }));
  app.use('/api/inbound/phone/rostelecom', jsonBody({ limit: 256 * 1024, verify: captureRostelecomBody }));
  // Только JSON-RPC POST /api/mcp: attach_file принимает до 5 МБ файла в base64 (#736).
  app.post('/api/mcp', jsonBody({ limit: MCP_JSON_BODY_LIMIT }));
  app.use(jsonBody({ limit: 5 * 1024 * 1024 }));
}
