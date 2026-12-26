// Роуты внешнего захвата багов (#349): управление токенами и cross-origin приём со внешних стендов.
import express, { type Request, type Response } from 'express';
import { viewerOf } from '../auth/middleware.js';
import {
  authenticateCaptureToken,
  createCaptureToken,
  createCaptureTokenSchema,
  envAllowedCaptureOrigins,
  externalCaptureSchema,
  ingestExternalBugCapture,
  isOriginAllowedForCapture,
  listCaptureTokens,
  revokeCaptureToken,
} from '../bugs/external-capture.js';
import { createApiRouter, wrap } from './shared.js';
import { t } from '@avateam/shared';

export const bugCaptureTokensRouter = createApiRouter();

bugCaptureTokensRouter.get('/bug-capture/tokens', wrap(async (req, res) => {
  res.json({ items: await listCaptureTokens(viewerOf(req)) });
}));

bugCaptureTokensRouter.post('/bug-capture/tokens', wrap(async (req, res) => {
  const input = createCaptureTokenSchema.parse(req.body ?? {});
  res.status(201).json(await createCaptureToken(viewerOf(req), input));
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

function applyCorsHeaders(res: Response, origin: string): void {
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  res.setHeader('Access-Control-Max-Age', '600');
}

function bearerTokenFrom(req: Request): string {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return '';
  const m = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return m?.[1] ?? '';
}

bugCaptureExternalRouter.options('/bug-capture/external', (req, res) => {
  const origin = req.headers.origin;
  if (typeof origin === 'string') {
    let ok = false;
    try {
      const parsed = new URL(origin);
      ok = parsed.protocol === 'chrome-extension:' || envAllowedCaptureOrigins().includes(parsed.origin);
      // Preflight не несёт Authorization: для HTTPS origin позволяем preflight пройти,
      // а окончательную проверку origin по токену делаем в POST (если origin не разрешён — 403 без CORS).
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') ok = true;
    } catch { ok = false; }
    if (ok) applyCorsHeaders(res, origin);
  }
  res.status(204).end();
});

bugCaptureExternalRouter.post(
  '/bug-capture/external',
  express.json({ limit: '28mb' }),
  wrap(async (req, res) => {
    const rawToken = bearerTokenFrom(req);
    const auth = await authenticateCaptureToken(rawToken);
    if (!auth) {
      res.status(401).json({ error: t('Недействительный или отозванный токен захвата багов') });
      return;
    }
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    if (!isOriginAllowedForCapture(origin, auth.allowedOrigins)) {
      res.status(403).json({ error: t('Origin не разрешён для этого токена захвата багов') });
      return;
    }
    if (origin) applyCorsHeaders(res, origin);
    const input = externalCaptureSchema.parse(req.body ?? {});
    const created = await ingestExternalBugCapture(auth, input);
    res.status(201).json(created);
  }),
);
