import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  accountId: vi.fn(),
  hasPermissionRole: vi.fn(),
  saveRecordPage: vi.fn(),
  createRecord: vi.fn(),
  recordReadScopeSql: vi.fn(),
  compositionOf: vi.fn(),
  releaseHeads: vi.fn(),
  projectsOfProduct: vi.fn(),
  assertProjectAccess: vi.fn(),
  readScopeOf: vi.fn(),
  projectKeysOfRecords: vi.fn(),
  visibleProjectTitles: vi.fn(),
}));

vi.mock('../db.js', () => ({ pool: { query: mocks.query } }));
vi.mock('../metamodel.js', () => ({ accountId: mocks.accountId }));
vi.mock('../permission-context.js', () => ({
  hasPermissionRole: mocks.hasPermissionRole,
  runWithActorPermissions: (_userId: number, fn: () => unknown) => fn(),
}));
vi.mock('../record-page/model.js', () => ({ saveRecordPage: mocks.saveRecordPage }));
vi.mock('../records.js', () => ({
  createRecord: mocks.createRecord,
  recordReadScopeSql: mocks.recordReadScopeSql,
}));
vi.mock('./product-releases.js', () => ({
  compositionOf: mocks.compositionOf,
  releaseHeads: mocks.releaseHeads,
}));
vi.mock('./products.js', () => ({ projectsOfProduct: mocks.projectsOfProduct }));
vi.mock('./project-access.js', () => ({
  assertProjectAccess: mocks.assertProjectAccess,
  readScopeOf: mocks.readScopeOf,
}));
vi.mock('./project-key.js', () => ({
  projectKeysOfRecords: mocks.projectKeysOfRecords,
  taskKeyFormatter: (map: ReadonlyMap<number, string>) => (id: number) => `${map.get(id) ?? 'AVA'}-${id}`,
}));
vi.mock('./visible-projects.js', () => ({ visibleProjectTitles: mocks.visibleProjectTitles }));

import {
  getSecurityVulnerabilitiesSummary,
  ingestSecurityVulnerabilities,
  parseCvssScore,
  parseVulnerabilityPayload,
} from './security-vulns.js';

const adminViewer = { userId: 1, role: 'admin' as const, isStaff: true };
const memberViewer = { userId: 5, role: 'member' as const, isStaff: true };
const externalViewer = { userId: 9, role: 'admin' as const, isStaff: false };

describe('dev/security-vulns (#450)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.accountId.mockResolvedValue(1);
    mocks.hasPermissionRole.mockReturnValue(false);
    mocks.saveRecordPage.mockResolvedValue(undefined);
    mocks.assertProjectAccess.mockResolvedValue(undefined);
    mocks.recordReadScopeSql.mockReturnValue('');
    mocks.readScopeOf.mockResolvedValue(undefined);
    mocks.projectKeysOfRecords.mockResolvedValue(new Map([[901, 'ERP'], [902, 'ERP']]));
    mocks.visibleProjectTitles.mockResolvedValue(new Map([[62459, 'Team ERP']]));
    mocks.projectsOfProduct.mockResolvedValue([62459]);
    mocks.compositionOf.mockResolvedValue([]);
    mocks.releaseHeads.mockResolvedValue([{
      id: 100, boardId: 1000, name: 'Релиз 2.0', version: '2.0', endsOn: null, closedAt: null,
      productId: 62459, productName: 'Team ERP',
    }]);
  });

  it('корректно считает CVSS v3.1 score из вектора и разбирает отчёт OSV-Scanner', () => {
    expect(parseCvssScore('CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H')).toBe(9.8);
    expect(parseCvssScore('7.5')).toBe(7.5);

    const parsed = parseVulnerabilityPayload({
      projectId: 62459,
      results: [{
        packages: [{
          package: { name: 'lodash', version: '4.17.20', ecosystem: 'npm' },
          groups: [{ ids: ['GHSA-35jh-r3h4-6jhm'], max_severity: '7.2' }],
          vulnerabilities: [
            {
              id: 'GHSA-35jh-r3h4-6jhm',
              summary: 'Command Injection in lodash',
              affected: [{ ranges: [{ events: [{ fixed: '4.17.21' }] }] }],
              references: [{ type: 'ADVISORY', url: 'https://github.com/advisories/GHSA-35jh-r3h4-6jhm' }],
            },
            {
              id: 'GHSA-crit-0001',
              summary: 'Critical RCE',
              severity: [{ type: 'CVSS_V3', score: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H' }],
            },
            {
              id: 'GHSA-low-0002',
              summary: 'Low severity issue',
              database_specific: { severity: 'LOW' },
            },
          ],
        }],
      }],
    });

    expect(parsed).toHaveLength(3);
    expect(parsed[0]).toMatchObject({
      advisoryId: 'GHSA-35jh-r3h4-6jhm',
      packageName: 'lodash',
      ecosystem: 'npm',
      severity: 'HIGH',
      cvssScore: 7.2,
      fixedVersion: '4.17.21',
    });
    expect(parsed[1]).toMatchObject({
      advisoryId: 'GHSA-crit-0001',
      severity: 'CRITICAL',
      cvssScore: 9.8,
    });
    expect(parsed[2]).toMatchObject({
      advisoryId: 'GHSA-low-0002',
      severity: 'LOW',
    });
  });

  it('создаёт dev-задачи в «Разборе» с P0/P1 и тегами security/dependency, отфильтровывая LOW/MEDIUM', async () => {
    mocks.query
      .mockResolvedValueOnce({ rows: [] }) // существующих задач нет
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }) // INSERT dev_intake_state #1
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }); // INSERT dev_intake_state #2
    mocks.createRecord
      .mockResolvedValueOnce({ id: 901 })
      .mockResolvedValueOnce({ id: 902 });

    const res = await ingestSecurityVulnerabilities({
      findings: [
        { advisoryId: 'CVE-2026-0001', packageName: 'express', ecosystem: 'npm', severity: 'CRITICAL', title: 'RCE', fixedVersion: '5.1.0', projectId: 62459 },
        { advisoryId: 'CVE-2026-0002', packageName: 'ws', ecosystem: 'npm', severity: 'HIGH', title: 'DoS', projectId: 62459 },
        { advisoryId: 'CVE-2026-0003', packageName: 'chalk', ecosystem: 'npm', severity: 'MEDIUM', title: 'Minor', projectId: 62459 },
      ],
    }, adminViewer);

    expect(res.created).toBe(2);
    expect(res.deduplicated).toBe(0);
    expect(res.skippedLowSeverity).toBe(1);
    expect(res.tasks.map((t) => [t.id, t.severity, t.advisoryId])).toEqual([
      [901, 'P0', 'CVE-2026-0001'],
      [902, 'P1', 'CVE-2026-0002'],
    ]);

    expect(mocks.createRecord).toHaveBeenNthCalledWith(1, expect.objectContaining({
      objectTypeKey: 'task',
      projectId: 62459,
      data: expect.objectContaining({
        _dev: true,
        severity: 'P0',
        tags: ['security', 'dependency'],
        advisoryId: 'CVE-2026-0001',
      }),
    }), 1);
    expect(mocks.createRecord).toHaveBeenNthCalledWith(2, expect.objectContaining({
      data: expect.objectContaining({
        _dev: true,
        severity: 'P1',
        tags: ['security', 'dependency'],
        advisoryId: 'CVE-2026-0002',
      }),
    }), 1);
    expect(String(mocks.query.mock.calls[1]![0])).toContain('INSERT INTO dev_intake_state');
    expect(mocks.saveRecordPage).toHaveBeenCalledTimes(2);
  });

  it('дедуплицирует повторную отправку (внутри батча и против уже созданных задач)', async () => {
    mocks.query.mockResolvedValueOnce({
      rows: [{ advisoryId: 'cve-2026-0001' }], // уже существует в БД
    });

    const res = await ingestSecurityVulnerabilities({
      findings: [
        { advisoryId: 'CVE-2026-0001', packageName: 'express', severity: 'CRITICAL', projectId: 62459 },
        { advisoryId: 'CVE-2026-0001', packageName: 'express', severity: 'CRITICAL', projectId: 62459 },
      ],
    }, adminViewer);

    expect(res.created).toBe(0);
    expect(res.deduplicated).toBe(2);
    expect(mocks.createRecord).not.toHaveBeenCalled();
  });

  it('считает открытые критические и высокие уязвимости для карточки релиза', async () => {
    mocks.query.mockResolvedValueOnce({
      rows: [
        {
          id: '901', title: '[P0] express: CVE-2026-0001', advisoryId: 'CVE-2026-0001',
          packageName: 'express', ecosystem: 'npm', severity: 'P0', vulnSeverity: 'CRITICAL',
          fixedVersion: '5.1.0', advisoryUrl: 'https://osv.dev/vulnerability/CVE-2026-0001',
          projectId: '62459', statusName: 'Новая', createdAt: '2026-12-15T10:00:00.000Z',
        },
        {
          id: '902', title: '[P1] ws: CVE-2026-0002', advisoryId: 'CVE-2026-0002',
          packageName: 'ws', ecosystem: 'npm', severity: 'P1', vulnSeverity: 'HIGH',
          fixedVersion: null, advisoryUrl: null,
          projectId: '62459', statusName: 'В работе', createdAt: '2026-12-15T11:00:00.000Z',
        },
      ],
    });

    const summary = await getSecurityVulnerabilitiesSummary(memberViewer, { releaseId: 100 });
    expect(summary.totalOpen).toBe(2);
    expect(summary.criticalCount).toBe(1);
    expect(summary.highCount).toBe(1);
    expect(summary.items[0]).toMatchObject({ id: 901, key: 'ERP-901', severity: 'P0', advisoryId: 'CVE-2026-0001' });
    expect(summary.items[1]).toMatchObject({ id: 902, key: 'ERP-902', severity: 'P1', advisoryId: 'CVE-2026-0002' });
  });

  it('RBAC: отклоняет member и внешних пользователей с 403, но пропускает ci_token', async () => {
    await expect(
      ingestSecurityVulnerabilities({ findings: [] }, memberViewer, { authKind: 'session' }),
    ).rejects.toMatchObject({ status: 403 });

    await expect(
      ingestSecurityVulnerabilities({ findings: [] }, memberViewer, { authKind: 'mcp' }),
    ).rejects.toMatchObject({ status: 403 });

    await expect(
      ingestSecurityVulnerabilities({ findings: [] }, externalViewer, { authKind: 'session' }),
    ).rejects.toMatchObject({ status: 403 });

    const ciRes = await ingestSecurityVulnerabilities({ findings: [] }, memberViewer, { authKind: 'ci_token' });
    expect(ciRes).toEqual({ created: 0, deduplicated: 0, skippedLowSeverity: 0, tasks: [] });
  });
});
