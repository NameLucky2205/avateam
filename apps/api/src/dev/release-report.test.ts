// Тесты итогов закрытия («Итог») и отчёта по релизам «Что сломали / Что починили»
// (GitLab #332): модульные + интеграционные на реальной PostgreSQL с проверкой RBAC.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool, runWithAccount } from '../db.js';
import { createRecord, getRecord, setStatus, updateRecordWithoutResult, type Viewer } from '../records.js';
import { inboxTools } from '../mcp/inbox-tools.js';
import { createBoard, moveRecord } from './boards.js';
import { mergeDuplicateIntakeRecord } from './intake-merge.js';
import {
  buildResolutionCounts,
  getReleaseReport,
  mergeReleaseOptions,
} from './release-report.js';
import {
  defaultResolutionForStatus,
  isTaskResolution,
  normalizeReleaseName,
  normalizeTaskResolution,
  TASK_RESOLUTION_LABELS,
} from './task-resolution.js';

const SLOW = { timeout: 60_000 };

describe('GitLab #332: чистые функции итогов и отчёта по релизам', () => {
  it('валидирует канонические итоги и подставляет итог по умолчанию', () => {
    expect(isTaskResolution('done')).toBe(true);
    expect(isTaskResolution('wont_do')).toBe(true);
    expect(isTaskResolution('duplicate')).toBe(true);
    expect(isTaskResolution('cannot_reproduce')).toBe(true);
    expect(isTaskResolution('invalid')).toBe(false);
    expect(TASK_RESOLUTION_LABELS.cannot_reproduce).toBe('Не воспроизводится');
    expect(normalizeTaskResolution('  duplicate ')).toBe('duplicate');
    expect(normalizeTaskResolution('')).toBeNull();

    expect(defaultResolutionForStatus('done', false)).toBe('done');
    expect(defaultResolutionForStatus('cancelled', false)).toBe('wont_do');
    expect(defaultResolutionForStatus('in_progress', true)).toBeNull();
    expect(normalizeReleaseName('  v0.13.0  ')).toBe('v0.13.0');
    expect(normalizeReleaseName('   ')).toBeNull();
  });

  it('buildResolutionCounts дедуплицирует задачи и считает итоги', () => {
    const counts = buildResolutionCounts([
      { id: 1, resolution: 'done' },
      { id: 1, resolution: 'done' }, // дубль (одна задача и в broken, и в fixed)
      { id: 2, resolution: 'wont_do' },
      { id: 3, resolution: 'duplicate' },
      { id: 4, resolution: 'cannot_reproduce' },
      { id: 5, resolution: null },
    ]);
    expect(counts).toEqual({
      done: 1,
      wont_do: 1,
      duplicate: 1,
      cannot_reproduce: 1,
      unset: 1,
    });
  });

  it('mergeReleaseOptions объединяет вехи и теги релизов без дублей', () => {
    const merged = mergeReleaseOptions(
      [
        { id: 10, title: 'v0.13.0', dueAt: '2026-12-20T00:00:00.000Z' },
        { id: 11, title: 'v0.14.0', dueAt: null },
      ],
      [
        { name: 'v0.13.0', foundCount: 2, fixedCount: 3 },
        { name: 'v0.12.9', foundCount: 1, fixedCount: 0 },
      ],
    );
    expect(merged.map((m) => m.name)).toEqual(['v0.13.0', 'v0.12.9', 'v0.14.0']);
    expect(merged[0]).toMatchObject({ name: 'v0.13.0', milestoneId: 10, foundCount: 2, fixedCount: 3 });
    expect(merged[1]).toMatchObject({ name: 'v0.12.9', milestoneId: null, foundCount: 1, fixedCount: 0 });
  });
});

describe('GitLab #332: интеграция на реальной PostgreSQL (Итог, дубли, отчёт по релизам и RBAC)', () => {
  const tag = `rel-332-${Date.now()}`;
  const relBroken = `v0.13.0-${tag}`;
  const relFixed = `v0.13.1-${tag}`;
  const createdRecordIds: number[] = [];
  const createdBoardIds: number[] = [];
  const createdUserIds: number[] = [];
  let ownerViewer: Viewer;
  let memberViewer: Viewer;
  let publicProjectId: number;
  let privateProjectId: number;
  let milestonesBoardId: number;

  beforeAll(async () => {
    await runWithAccount(1, async () => {
      const ownerRow = (await pool.query<{ id: number }>(
        `SELECT id FROM users WHERE account_id = 1 AND role = 'owner' AND status = 'active' ORDER BY id LIMIT 1`,
      )).rows[0];
      if (!ownerRow) throw new Error('В тестовой БД не найден активный owner');
      ownerViewer = { userId: Number(ownerRow.id), role: 'owner', isStaff: true };

      const memberRow = (await pool.query<{ id: number }>(
        `INSERT INTO users (account_id, login, name, role, status)
         VALUES (1, $1, 'Участник Релиз', 'member', 'active')
         RETURNING id`,
        [`${tag}-member`],
      )).rows[0]!;
      createdUserIds.push(Number(memberRow.id));
      memberViewer = { userId: Number(memberRow.id), role: 'member', isStaff: true };

      const pubProj = await createRecord(
        { objectTypeKey: 'project', title: `Публичный ${tag}`, data: {}, assigneeIds: [] },
        ownerViewer.userId,
      );
      publicProjectId = Number(pubProj.id);
      createdRecordIds.push(publicProjectId);

      const privProj = await createRecord(
        {
          objectTypeKey: 'project',
          title: `Приватный ${tag}`,
          data: {},
          assigneeIds: [],
          projectVisibility: { mode: 'private', userIds: [] },
        },
        ownerViewer.userId,
      );
      privateProjectId = Number(privProj.id);
      createdRecordIds.push(privateProjectId);

      const msBoard = await createBoard(
        { name: `Вехи ${tag}`, kind: 'milestones', projectId: publicProjectId },
        ownerViewer.userId,
        ownerViewer,
      );
      milestonesBoardId = Number(msBoard.id);
      createdBoardIds.push(milestonesBoardId);

      const milestoneRec = await createRecord(
        {
          objectTypeKey: 'task',
          title: relFixed,
          projectId: publicProjectId,
          dueAt: '2026-12-25T10:00:00.000Z',
          data: { _dev: true },
          assigneeIds: [],
        },
        ownerViewer.userId,
      );
      createdRecordIds.push(Number(milestoneRec.id));
      await moveRecord(Number(milestoneRec.id), msBoard.columns[0]!.id, ownerViewer.userId, 1, undefined, ownerViewer);
    });
  }, SLOW.timeout);

  afterAll(async () => {
    await runWithAccount(1, async () => {
      if (createdRecordIds.length > 0) {
        await pool.query('DELETE FROM dev_intake_state WHERE account_id = 1 AND record_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM project_access WHERE account_id = 1 AND project_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM record_links WHERE from_id = ANY($1::bigint[]) OR to_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM record_locations WHERE record_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM record_assignees WHERE record_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM record_actions WHERE record_id = ANY($1::bigint[])', [createdRecordIds]);
        await pool.query('DELETE FROM records WHERE account_id = 1 AND id = ANY($1::bigint[])', [createdRecordIds]);
      }
      if (createdBoardIds.length > 0) {
        await pool.query('DELETE FROM boards WHERE account_id = 1 AND id = ANY($1::bigint[])', [createdBoardIds]);
      }
      if (createdUserIds.length > 0) {
        await pool.query('DELETE FROM outbox WHERE event_id IN (SELECT id FROM domain_events WHERE actor_id = ANY($1::bigint[]))', [createdUserIds]);
        await pool.query('DELETE FROM domain_events WHERE actor_id = ANY($1::bigint[])', [createdUserIds]);
        await pool.query('DELETE FROM users WHERE account_id = 1 AND id = ANY($1::bigint[])', [createdUserIds]);
      }
    });
  }, SLOW.timeout);

  async function makeTask(
    title: string,
    projectId: number,
    data: Record<string, unknown> = {},
    assigneeIds: number[] = [ownerViewer.userId],
  ): Promise<number> {
    const rec = await createRecord(
      {
        objectTypeKey: 'task',
        title,
        statusKey: 'new',
        projectId,
        dueAt: '2026-12-30T10:00:00.000Z',
        data: { _dev: true, ...data },
        assigneeIds,
      },
      ownerViewer.userId,
    );
    const id = Number(rec.id);
    createdRecordIds.push(id);
    return id;
  }

  it('setStatus проставляет и очищает resolution, а склейка дубля и MCP triage_record ставят duplicate', async () => {
    await runWithAccount(1, async () => {
      const tDone = await makeTask(`Итог сделано ${tag}`, publicProjectId);
      const tNoRepro = await makeTask(`Не воспроизводится ${tag}`, publicProjectId);
      const tOrig = await makeTask(`Оригинал ${tag}`, publicProjectId);
      const tDupMerge = await makeTask(`Дубль merge ${tag}`, publicProjectId);
      const tDupMcp = await makeTask(`Дубль mcp ${tag}`, publicProjectId);

      // Закрытие в done без явного resolution → 'done'; возврат в работу → очищает resolution
      await setStatus(tDone, 'done', ownerViewer.userId, { role: 'owner' });
      expect((await getRecord(tDone, ownerViewer))?.data?.resolution).toBe('done');
      await setStatus(tDone, 'in_progress', ownerViewer.userId, { role: 'owner' });
      expect((await getRecord(tDone, ownerViewer))?.data?.resolution).toBeUndefined();

      // Явный итог cannot_reproduce при отмене
      await setStatus(tNoRepro, 'cancelled', ownerViewer.userId, {
        role: 'owner',
        resolution: 'cannot_reproduce',
      });
      expect((await getRecord(tNoRepro, ownerViewer))?.data?.resolution).toBe('cannot_reproduce');

      // Склейка дубля во входящих автоматически ставит resolution = 'duplicate'
      const merged = await mergeDuplicateIntakeRecord(tDupMerge, { targetRecordId: tOrig }, ownerViewer);
      expect(merged.resolution).toBe('duplicate');
      expect((await getRecord(tDupMerge, ownerViewer))?.data?.resolution).toBe('duplicate');

      // MCP triage_record(action='duplicate') также ставит resolution = 'duplicate'
      const triageTool = inboxTools.find((t) => t.name === 'triage_record')!;
      const mcpRes = await triageTool.handler(
        { recordId: tDupMcp, action: 'duplicate', duplicateOfId: tOrig, reason: 'Повтор бага' },
        ownerViewer,
      ) as { resolution: string };
      expect(mcpRes.resolution).toBe('duplicate');
      expect((await getRecord(tDupMcp, ownerViewer))?.data?.resolution).toBe('duplicate');
    });
  }, SLOW.timeout);

  it('getReleaseReport строит «Что сломали / Что починили» с итогами и уважает RBAC приватного проекта', async () => {
    await runWithAccount(1, async () => {
      const pubBug = await makeTask(
        `Публичный баг ${tag}`,
        publicProjectId,
        { foundInRelease: relBroken, fixedInRelease: relFixed },
        [memberViewer.userId],
      );
      await setStatus(pubBug, 'done', ownerViewer.userId, { role: 'owner', resolution: 'done' });

      const privBug = await makeTask(
        `Секретный баг ${tag}`,
        privateProjectId,
        { foundInRelease: relBroken, fixedInRelease: relFixed },
        [ownerViewer.userId],
      );
      await updateRecordWithoutResult(privBug, { data: { resolution: 'wont_do' } }, ownerViewer.userId);

      // Owner видит обе задачи (и публичную, и приватную)
      const ownerBroken = await getReleaseReport({ release: relBroken }, ownerViewer);
      expect(ownerBroken.broken.map((x) => x.id)).toContain(pubBug);
      expect(ownerBroken.broken.map((x) => x.id)).toContain(privBug);
      expect(ownerBroken.resolutions.done).toBeGreaterThanOrEqual(1);
      expect(ownerBroken.resolutions.wont_do).toBeGreaterThanOrEqual(1);
      expect(ownerBroken.releases.some((r) => r.name === relFixed && r.milestoneId != null)).toBe(true);

      const ownerFixed = await getReleaseReport({ release: relFixed }, ownerViewer);
      expect(ownerFixed.fixed.map((x) => x.id)).toContain(pubBug);
      expect(ownerFixed.fixed.map((x) => x.id)).toContain(privBug);

      // Member видит только задачу публичного проекта и НЕ видит приватную
      const memberReport = await getReleaseReport({ release: relBroken }, memberViewer);
      expect(memberReport.broken.map((x) => x.id)).toContain(pubBug);
      expect(memberReport.broken.map((x) => x.id)).not.toContain(privBug);
    });
  }, SLOW.timeout);
});
