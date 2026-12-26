import { describe, expect, it } from 'vitest';
import type { WorkflowOnecStatus } from '@avateam/shared';
import { onecErrorText, onecFreshness } from './freshness';

const NOW = Date.parse('2026-10-12T10:20:00Z');
const status = (patch: Partial<WorkflowOnecStatus>): WorkflowOnecStatus =>
  ({ configured: true, status: 'configured', lastSync: null, intervalMinutes: 60, ...patch });

describe('свежесть данных 1С', () => {
  it('зелёный, пока загрузка идёт по расписанию', () => {
    expect(onecFreshness(status({ lastSuccessAt: '2026-10-12T10:00:00Z', lastAttemptAt: '2026-10-12T09:59:00Z' }), NOW).state).toBe('ok');
  });

  it('жёлтый, если час с запасом прошёл, а новой загрузки нет', () => {
    expect(onecFreshness(status({ lastSuccessAt: '2026-10-12T08:30:00Z' }), NOW).state).toBe('late');
  });

  it('красный, если последняя попытка упала, даже когда данные ещё свежие', () => {
    const result = onecFreshness(status({ lastSuccessAt: '2026-10-12T09:50:00Z', lastErrorAt: '2026-10-12T10:10:00Z', lastError: 'x' }), NOW);
    expect(result).toMatchObject({ state: 'bad', failed: true });
  });

  it('красный, если данных нет больше суток', () => {
    expect(onecFreshness(status({ lastSuccessAt: '2026-10-11T08:00:00Z' }), NOW).state).toBe('bad');
  });

  it('серый, если 1С не подключена; до первой попытки берёт время данных', () => {
    expect(onecFreshness(status({ configured: false, status: 'not_configured' }), NOW).state).toBe('off');
    const legacy = status({ lastSync: { at: '2026-10-12T10:00:00Z', contracts: 1, linkedContracts: 1, invoices: 1, linkedInvoices: 1, clientInvoices: 1 } });
    expect(onecFreshness(legacy, NOW).state).toBe('ok');
  });

  it('видит идущую загрузку', () => {
    expect(onecFreshness(status({ lastSuccessAt: '2026-10-12T09:15:00Z', lastAttemptAt: '2026-10-12T10:15:00Z' }), NOW).running).toBe(true);
  });

  it('переводит ошибку 1С на человеческий', () => {
    expect(onecErrorText('1C request failed (network, timeout or redirect)')).toMatch(/не ответила/);
    expect(onecErrorText('1C returned HTTP 401 (Catalog_Контрагенты)')).toMatch(/логин/);
  });
});
