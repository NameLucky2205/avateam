import { beforeEach, describe, expect, it, vi } from 'vitest';
const { query, send, state } = vi.hoisted(() => ({ query: vi.fn(), send: vi.fn(), state: {
  account: null as number | null, canView: true, active: true, creator: 7 as number | null, subscriptionActive: true,
} }));
vi.mock('./db.js', () => ({
  pool: { query }, bypassQuery: vi.fn(), tx: vi.fn(), currentAccountId: () => state.account,
  runWithAccount: <T>(account: number, fn: () => T): T => {
    const old = state.account; state.account = account;
    try {
      const result = fn();
      if (result instanceof Promise) return result.finally(() => { state.account = old; }) as T;
      state.account = old; return result;
    } catch (error) { state.account = old; throw error; }
  },
}));
vi.mock('./metamodel.js', () => ({ accountId: async () => state.account ?? 1, accountTimezone: async () => 'UTC', getObjectTypeByKey: async () => ({ id: 10, fields: [] }) }));
vi.mock('./permissions.js', async () => {
  const context = await import('./permission-context.js');
  return { assertFieldsViewable: vi.fn(), can: async () => context.permissionRoleAllows(10, 'view'),
    viewableObjectTypeIds: async () => context.permissionRoleAllows(10, 'view') ? [10] : [] };
});
vi.mock('./records.js', async () => ({ recordReadScopeSql: (await import('./permission-context.js')).customPermissionReadSql }));
vi.mock('./reports-resolve.js', () => ({ resolveReportConfig: async (config: unknown) => config }));
vi.mock('./reports-export.js', () => ({ reportToText: (result: unknown) => JSON.stringify(result), reportToHtml: (result: unknown) => JSON.stringify(result) }));
vi.mock('./email/model.js', () => ({ sendMessage: send }));
import { runWithAccount } from './db.js';
import { runWithPermissionRole, currentPermissionActor } from './permission-context.js';
import { runReport, type ReportConfig } from './reports.js';
import { drillDownRecords } from './reports-drill.js';
import { deliverSubscription } from './report-subscriptions.js';
const config: ReportConfig = { objectTypeKey: 'deal', dimension: { kind: 'status' }, metric: { kind: 'count' }, chartType: 'table' };
const row = { id: 1, account_id: 2, report_id: 3, report_name: 'Outdated name', config, recipients: ['old@example.com'],
  schedule: { freq: 'daily' as const, interval: 1 }, next_run_at: '2026-10-29T00:00:00Z', created_by: 99 };
const viewer = { userId: 7, role: 'admin' as const, isStaff: true };
beforeEach(() => {
  vi.resetAllMocks(); state.account = null; state.canView = true; state.active = true; state.creator = 7; state.subscriptionActive = true;
  query.mockImplementation(async (sql: string) => {
    if (sql.includes('FROM report_subscriptions')) return { rows: state.subscriptionActive ? [{ ...row, created_by: state.creator, report_name: 'Fresh report', recipients: ['fresh@example.com'] }] : [] };
    if (sql.includes('u.permission_role_id')) return { rows: [{ roleId: 10, active: true, status: state.active ? 'active' : 'disabled' }] };
    if (sql.includes('FROM permission_role_rules')) return { rows: [{ objectTypeId: 10, canView: state.canView, canCreate: false, canEdit: false, canDelete: false, rowScope: 'own' }] };
    if (sql.includes('FROM users')) return { rows: state.active ? [{ role: 'admin', isStaff: true }] : [] };
    expect(currentPermissionActor()).toBe(7);
    expect(sql).toMatch(/r\.author_id=|AND FALSE/);
    if (sql.includes('count(')) return { rows: [{ n: 0 }] };
    if (sql.startsWith('SELECT  COUNT')) return { rows: [{ value: 0 }] };
    return { rows: [] };
  });
  send.mockImplementation(async () => { expect(currentPermissionActor()).toBe(7); expect(state.account).toBe(2); });
});
describe('права автора отчёта на границах агрегации и рассылки', () => {
  it('прямые запуск и детализация загружают ограничивающую роль до SQL и не возвращают запрещённые строки', async () => {
    state.canView = false;
    await runWithAccount(2, async () => {
      expect((await runReport(config, viewer)).total).toBe(0);
      expect(await drillDownRecords(config, viewer, undefined, null, null)).toEqual({ total: 0, rows: [] });
    });
    expect(query.mock.calls.filter(([sql]) => sql.includes('FROM records')).every(([sql]) => sql.includes('AND FALSE'))).toBe(true);
  });
  it('повторно читает автора/получателей и сохраняет контекст роли до постановки письма в очередь', async () => {
    await deliverSubscription(row);
    expect(send).toHaveBeenCalledWith({ userId: 7, role: 'admin' }, expect.objectContaining({ to: 'fresh@example.com', subject: 'Отчёт: Fresh report' }));
    expect(query.mock.calls.find(([sql]) => sql.includes('FROM report_subscriptions'))?.[1]).toEqual([2, 1]);
    expect(state.account).toBeNull();
  });
  it('отозванное право чтения отменяет рассылку даже внутри прежнего контекста того же автора', async () => {
    await runWithAccount(2, () => runWithPermissionRole(7, async () => {
      state.canView = false;
      await expect(deliverSubscription(row)).rejects.toMatchObject({ status: 403 });
    }));
    expect(send).not.toHaveBeenCalled();
  });
  it('отсутствующий/неактивный автор и выключенная подписка не отправляют письмо', async () => {
    state.creator = null;
    await expect(deliverSubscription(row)).rejects.toThrow('Автор подписки удалён');
    state.creator = 7; state.active = false;
    await expect(deliverSubscription(row)).rejects.toThrow('Автор подписки удалён');
    state.active = true; state.subscriptionActive = false;
    await expect(deliverSubscription(row)).rejects.toThrow('Подписка или отчёт недоступны');
    expect(send).not.toHaveBeenCalled();
  });
});
