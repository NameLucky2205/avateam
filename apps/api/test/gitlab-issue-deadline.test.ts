import { expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { accountId, accountTimezone } from '../src/metamodel.js';
import { normalizeRecordDate } from '../src/record-dates.js';
import { updateRecordWithoutResult } from '../src/records.js';
import { syncGitLabIssue, type SyncGitLabIssueDeps } from '../src/integrations/gitlab-issue.js';
import { exportTasksView } from '../src/dev/dev-export.js';
import { testActorId } from './task-fixture.js';

it('получает срок из GitLab, защищает локальную правку под блокировкой и показывает расхождение в файле', { timeout: 60_000 }, async () => {
  const account = await accountId();
  const actor = await testActorId();
  const viewer = { userId: actor, role: 'owner' as const, isStaff: true };
  const repoPath = 'team/issue-' + crypto.randomUUID();
  const input = { repoPath, iid: 42, title: repoPath, action: 'open', dueDate: '2030-12-20' };
  const deps = { resolveActor: async () => actor, saveTaskPage: async () => {} };
  const { recordId } = await syncGitLabIssue(input, { silent: true }, deps);
  if (!recordId) throw new Error('Нет связанной задачи');
  const csv = async () => (await exportTasksView('csv', {}, viewer, [recordId])).body.toString('utf8');
  const date = async () => (await pool.query('SELECT due_at FROM records WHERE id=$1', [recordId])).rows[0].due_at?.toISOString();
  try {
    const zone = await accountTimezone();
    const update = { ...input, action: 'update', dueDateChanged: true, previousDueDate: '2030-12-20', dueDate: '2030-12-24' };
    // Вклиниваем перенос между чтением задачи и её обновлением из другого вебхука.
    function race(next: typeof update): SyncGitLabIssueDeps['updateTaskRecord'] {
      let first = true;
      return async (id, { expectedDueAt, expectedGitLabDeadline, ...patch }) => {
        if (first) {
          first = false;
          await syncGitLabIssue(next, { silent: true }, deps);
        }
        await updateRecordWithoutResult(id, patch, null, expectedDueAt, expectedGitLabDeadline);
      };
    }
    await syncGitLabIssue({ ...input, action: 'update', labels: ['обновление'] }, { silent: true },
      { ...deps, updateTaskRecord: race(update) });
    const incoming = normalizeRecordDate(update.dueDate, 'due', zone);
    expect(await date()).toBe(incoming);
    const meta = async () => (await pool.query("SELECT data->'_gitlabIssue' AS issue FROM records WHERE id=$1", [recordId])).rows[0].issue;
    expect(await meta()).toMatchObject({ labels: ['обновление'], deadline: { date: update.dueDate, conflict: false } });
    const repeated = { ...update, previousDueDate: update.dueDate, dueDate: '2030-12-25' };
    await syncGitLabIssue(repeated, { silent: true }, { ...deps, updateTaskRecord: race(repeated) });
    expect(await date()).toBe(normalizeRecordDate(repeated.dueDate, 'due', zone));
    expect(await meta()).toMatchObject({ deadline: { date: repeated.dueDate, conflict: false } });
    const nowDue = normalizeRecordDate(repeated.dueDate, 'due', zone);
    await expect(updateRecordWithoutResult(recordId, { dueAt: null }, null, nowDue, { date: update.dueDate }))
      .rejects.toMatchObject({ status: 409, code: 'record_due_changed' });
    expect(await csv()).toContain('GitLab');
    const manual = '2030-12-21T07:00:00.000Z';
    await updateRecordWithoutResult(recordId, { dueAt: manual }, actor);
    await expect(updateRecordWithoutResult(recordId, { dueAt: null }, null, incoming))
      .rejects.toMatchObject({ status: 409, code: 'record_due_changed' });
    await syncGitLabIssue({ ...update, previousDueDate: repeated.dueDate, dueDate: null }, { silent: true }, deps);
    expect(await date()).toBe(manual);
    expect(await csv()).toContain('ERP · расхождение с GitLab');
  } finally {
    await pool.query('DELETE FROM git_issue_links WHERE account_id=$1 AND record_id=$2', [account, recordId]);
    await pool.query('DELETE FROM records WHERE account_id=$1 AND id=$2', [account, recordId]);
  }
});
