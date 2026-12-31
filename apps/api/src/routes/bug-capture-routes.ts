// Роуты внешнего захвата багов (#349, #465): управление токенами и cross-origin приём со внешних стендов.
import type { Request, Response } from 'express';
import { t } from '@avateam/shared';
import { viewerOf } from '../auth/middleware.js';
import { jsonBody } from '../security/json-body.js';
import {
  authenticateCaptureToken,
  createCaptureToken,
  createCaptureTokenSchema,
  enforceCaptureRateLimit,
  externalCaptureSchema,
  ingestExternalBugCapture,
  isCaptureStandUser,
  isOriginAllowedForCapture,
  listCaptureTokens,
  revokeCaptureToken,
} from '../bugs/external-capture.js';
import { createApiRouter, wrap } from './shared.js';

export const bugCaptureTokensRouter = createApiRouter();

bugCaptureTokensRouter.get('/bug-capture/tokens', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  res.set('Cache-Control', 'no-store').json({ items: await listCaptureTokens(viewer), standAccount: isCaptureStandUser(viewer) });
}));

bugCaptureTokensRouter.post('/bug-capture/tokens', wrap(async (req, res) => {
  const input = createCaptureTokenSchema.parse(req.body ?? {});
  res.set('Cache-Control', 'no-store').status(201).json(await createCaptureToken(viewerOf(req), input));
}));

bugCaptureTokensRouter.delete('/bug-capture/tokens/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(404).json({ error: t('Токен не найден') });
    return;
  }
  const ok = await revokeCaptureToken(viewerOf(req), id);
  if (!ok) {
    res.status(404).json({ error: t('Токен не найден или уже отозван') });
    return;
  }
  res.json({ ok: true });
}));

export const bugCaptureExternalRouter = createApiRouter();
// Транспортный предел учитывает base64 и диагностику. У самого видео отдельный предел.
const CAPTURE_JSON_LIMIT = 28 * 1024 * 1024;
const parseCapture = jsonBody({ limit: CAPTURE_JSON_LIMIT });

function applyCorsHeaders(res: Response, origin: string): void {
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Locale');
  res.setHeader('Access-Control-Max-Age', '600');
}

function bearerTokenFrom(req: Request): string {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return '';
  const m = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return m?.[1] ?? '';
}

bugCaptureExternalRouter.options('/bug-capture/external', (req, res) => {
  // В preflight нет токена. Разрешаем только адреса из BUG_CAPTURE_ALLOWED_ORIGINS.
  res.vary('Origin');
  const origin = req.get('Origin');
  if (origin && isOriginAllowedForCapture(origin, [])) applyCorsHeaders(res, origin);
  res.status(204).end();
});

bugCaptureExternalRouter.post(
  '/bug-capture/external',
  wrap(async (req, res) => {
    res.vary('Origin');
    res.set('Cache-Control', 'no-store');
    if (Number(req.get('Content-Length')) > CAPTURE_JSON_LIMIT) {
      res.status(413).json({ error: t('Размер отчёта с вложениями превышает 28 МБ') });
      return;
    }
    const rawToken = bearerTokenFrom(req);
    const auth = await authenticateCaptureToken(rawToken);
    if (!auth) {
      res.status(401).json({ error: t('Токен захвата багов недействителен, истёк или отозван') });
      return;
    }
    const origin = req.get('Origin');
    if (!origin || !isOriginAllowedForCapture(origin, auth.allowedOrigins)) {
      res.status(403).json({ code: 'origin_denied', error: t('Origin не разрешён для этого токена захвата багов') });
      return;
    }
    applyCorsHeaders(res, origin);
    // Проверяем право и квоту до выделения памяти под видео. Парсер ограничивает
    // также поток без Content-Length и размер распакованного JSON.
    await enforceCaptureRateLimit(auth, req.ip);
    await new Promise<void>((resolve, reject) => {
      parseCapture(req, res, error => { if (error) reject(error); else resolve(); });
    });
    const input = externalCaptureSchema.parse(req.body ?? {});
    const created = await ingestExternalBugCapture(auth, input, origin);
    res.status(201).json(created);
  }),
);
