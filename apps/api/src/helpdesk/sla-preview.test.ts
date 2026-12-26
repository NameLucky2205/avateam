import type { NextFunction, Request, Response } from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { helpdeskRouter } from './routes.js';

const query = vi.hoisted(() => vi.fn());
vi.mock('../db.js', async (original) => ({ ...await original<typeof import('../db.js')>(), pool: { query } }));

function readSettings(role: string): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    let status = 200;
    const req = {
      method: 'GET', url: '/helpdesk/settings', headers: {},
      auth: { accountId: 7, userId: 8, role, isStaff: true },
    } as unknown as Request;
    const res = {
      status(code: number) { status = code; return this; },
      json(body: unknown) { resolve({ status, body }); return this; },
    } as unknown as Response;
    (helpdeskRouter as unknown as { handle(rq: Request, rs: Response, next: NextFunction): void })
      .handle(req, res, reject);
  });
}

afterEach(() => query.mockReset());

describe('GET /helpdesk/settings — статусы для проверки SLA', () => {
  it.each(['owner', 'admin'])('передаёт лимиты своего аккаунта в порядке выбора первого статуса (%s)', async (role) => {
    const slaStatuses = [
      { key: 'incoming', name: 'Поступило', minutes: 32 },
      { key: 'new', name: 'Новое', minutes: null },
    ];
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('u.permission_role_id')) return { rows: [{ roleId: null, status: 'active' }] };
      if (sql.includes('s.time_limit_minutes')) return { rows: slaStatuses };
      return { rows: [] };
    });
    const result = await readSettings(role);
    expect(result).toMatchObject({ status: 200, body: { slaStatuses, sla: { schedule: null, levels: {} } } });
    expect(query).toHaveBeenCalledWith(expect.stringMatching(
      /s\.status_set_id = ot\.status_set_id.*ot\.account_id = \$1 AND ot\.key = 'ticket'.*ORDER BY s\.is_initial DESC, s\.position, s\.id/s,
    ), [7]);
  });

  it('для сотрудника без прав настройки список статусов не запрашивается', async () => {
    expect((await readSettings('member')).status).toBe(403);
    expect(query).not.toHaveBeenCalled();
  });
});
