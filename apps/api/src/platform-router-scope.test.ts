import { describe, expect, it, vi } from 'vitest';
import type { Request, Response, Router } from 'express';
vi.mock('./db.js', () => ({ pool: { query: vi.fn() }, tx: vi.fn() }));
vi.mock('./metamodel.js', () => ({ accountId: vi.fn() }));
vi.mock('./permission-context.js', () => ({ auditPermissionChange: vi.fn(), hasPermissionRole: () => false }));
vi.mock('./auth/middleware.js', () => ({ viewerOf: () => ({ userId: 1, role: 'member', isStaff: false }) }));
vi.mock('./data-quality.js', () => ({ applyQualityFix: vi.fn(), previewQualityFix: vi.fn(), qualityRecords: vi.fn(), qualitySummary: vi.fn() }));
import { permissionRolesRouter } from './permission-roles.js';
import { dataQualityRouter } from './data-quality-routes.js';
import { replyTemplatesRouter } from './email/reply-templates.js';

function dispatch(router: Router, path: string): Promise<number> {
  return new Promise((resolve, reject) => {
    let status = 200;
    const req = { method: 'GET', url: path, originalUrl: '/api' + path, baseUrl: '/api', headers: {}, params: {}, query: {} } as unknown as Request;
    const res = { status: (code: number) => { status = code; return res; }, json: () => { resolve(status); } } as unknown as Response;
    router(req, res, (error?: unknown) => { if (error) reject(error); else resolve(200); });
  });
}
describe('гейты платформенных роутеров', () => {
  it('не закрывают чужие API-маршруты, но защищают свои префиксы', async () => {
    for (const router of [permissionRolesRouter, dataQualityRouter, replyTemplatesRouter]) expect(await dispatch(router, '/ping')).toBe(200);
    expect(await dispatch(permissionRolesRouter, '/permission-roles')).toBe(401);
    expect(await dispatch(dataQualityRouter, '/data-quality')).toBe(401);
    expect(await dispatch(replyTemplatesRouter, '/mail/reply-templates')).toBe(403);
  });
});
