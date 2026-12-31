import { readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import { installRequestParsers } from '../http/request-parsers.js';

describe('Внешний захват багов: CORS preflight, fail-closed CORS и лимит тела 28 МБ', () => {
  const app = express();
  installRequestParsers(app, ['https://erp.example.com']);

  let server: Server;
  let base = '';

  beforeAll(async () => {
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
        resolve();
      });
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('пропускает OPTIONS /api/bug-capture/external мимо глобального cors() и разрешает только BUG_CAPTURE_ALLOWED_ORIGINS', async () => {
    vi.stubEnv('BUG_CAPTURE_ALLOWED_ORIGINS', 'https://staging-stand.example.org');

    const allowed = await fetch(`${base}/api/bug-capture/external`, {
      method: 'OPTIONS',
      headers: {
        origin: 'https://staging-stand.example.org',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'authorization, content-type, x-locale',
      },
    });
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get('access-control-allow-origin')).toBe('https://staging-stand.example.org');
    expect(allowed.headers.get('access-control-allow-methods')).toBe('POST, OPTIONS');
    expect(allowed.headers.get('access-control-allow-headers')).toBe('Authorization, Content-Type, X-Locale');
    expect(allowed.headers.get('vary')).toContain('Origin');

    const denied = await fetch(`${base}/api/bug-capture/external`, {
      method: 'OPTIONS',
      headers: {
        origin: 'https://denied-stand.example.org',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'authorization, content-type',
      },
    });
    expect(denied.status).toBe(204);
    expect(denied.headers.get('access-control-allow-origin')).toBeNull();
    expect(denied.headers.get('vary')).toContain('Origin');
  });

  it('server.ts, request-parsers.ts и bug-capture-routes.ts задают fail-closed CORS и ленивый лимит 28 МБ после auth и квоты', () => {
    const serverSrc = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
    const parsersSrc = readFileSync(new URL('../http/request-parsers.ts', import.meta.url), 'utf8');
    const routeSrc = readFileSync(new URL('../routes/bug-capture-routes.ts', import.meta.url), 'utf8');

    expect(serverSrc).toContain("process.env.NODE_ENV === 'production' ? '' : 'http://localhost:5173'");
    expect(serverSrc).toContain('installRequestParsers(app, corsOrigins)');
    expect(serverSrc).not.toContain("app.use('/api', bugCaptureExternalRouter)");

    const bugRouterIdx = parsersSrc.indexOf("app.use('/api', bugCaptureExternalRouter)");
    const corsIdx = parsersSrc.indexOf('cors({ origin: webOrigins.length > 0 ? webOrigins : false })');
    const globalBodyIdx = parsersSrc.indexOf('app.use(jsonBody({ limit: 5 * 1024 * 1024 }))');
    expect(bugRouterIdx).toBeGreaterThan(-1);
    expect(corsIdx).toBeGreaterThan(bugRouterIdx);
    expect(globalBodyIdx).toBeGreaterThan(corsIdx);

    expect(routeSrc).toContain('const CAPTURE_JSON_LIMIT = 28 * 1024 * 1024');
    expect(routeSrc).toContain('const parseCapture = jsonBody({ limit: CAPTURE_JSON_LIMIT })');
    expect(routeSrc).not.toContain('express.json(');

    const authIdx = routeSrc.indexOf('authenticateCaptureToken(rawToken)');
    const originIdx = routeSrc.indexOf('isOriginAllowedForCapture(origin, auth.allowedOrigins)');
    const rateIdx = routeSrc.indexOf('enforceCaptureRateLimit(auth, req.ip)');
    const parseIdx = routeSrc.indexOf('parseCapture(req, res');
    expect(authIdx).toBeGreaterThan(-1);
    expect(originIdx).toBeGreaterThan(authIdx);
    expect(rateIdx).toBeGreaterThan(originIdx);
    expect(parseIdx).toBeGreaterThan(rateIdx);
  });
});
