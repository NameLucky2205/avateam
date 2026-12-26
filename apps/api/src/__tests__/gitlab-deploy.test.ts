// Выкладка → стадия задачи на живой базе (GitLab #165): задачи выкладки —
// попавшее в основную ветку до выложенного push-а; неудача — пометка, а
// прежняя успешная стадия остаётся.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { handlePush } from '../integrations/gitlab.js';
import { handleDeployment } from '../integrations/gitlab-deploy.js';
import { handleMergeRequest } from '../integrations/gitlab-mr.js';
import { recordDelivery } from '../git/events.js';
import { ensureRepo, type GitRepo } from '../git/repos.js';
import { deliveriesOf } from '../git/deployments.js';
import * as recordModel from '../records.js';

const MARK = `gitdep${Date.now()}`;
const SLOW = { timeout: 60000 };
const A = 'a1'.repeat(20);
const B = 'b2'.repeat(20);
let first = 0;
let second = 0;
let third = 0;
let fourth = 0;
const C = 'c3'.repeat(20);
const D = 'd4'.repeat(20);
let repo: GitRepo;

const task = async (title: string): Promise<number> => {
  const acc = await accountId();
  return Number((await pool.query(
    `INSERT INTO records (account_id, object_type_id, title)
     SELECT $1, ot.id, $2 FROM object_types ot WHERE ot.account_id = $1 AND ot.key = 'task' RETURNING id`,
    [acc, `${MARK} ${title}`])).rows[0].id);
};

/** Push в основную ветку через журнал — как приходит настоящий. */
async function pushMain(sha: string, recordId: number, n: number): Promise<void> {
  const payload = {
    object_kind: 'push', ref: 'refs/heads/main', after: sha, user_username: 'nobody-in-erp', project: { name: 'app' },
    commits: [{ id: sha, message: `fix: правка\n\ncloses AVA-${recordId}` }],
  };
  const { id } = await recordDelivery({ deliveryId: `${MARK}-push-${n}`, eventName: 'Push Hook', payload, repoId: repo.id });
  await handlePush(payload as never, { repo, eventId: id });
}

async function deploy(sha: string, status: string, n: number) {
  const payload = {
    object_kind: 'deployment' as const, status, deployment_id: 7000 + n, environment: 'production',
    status_changed_at: '2026-10-22T05:00:00Z', sha, ref: 'main', project: { name: 'app' },
  };
  const { id } = await recordDelivery({ deliveryId: `${MARK}-dep-${n}`, eventName: 'Deployment Hook', payload, repoId: repo.id });
  return handleDeployment(payload, { repo, eventId: id });
}

beforeAll(async () => {
  first = await task('первая');
  second = await task('вторая');
  third = await task('третья — только MR');
  fourth = await task('четвёртая — повтор после сбоя комментария');
  repo = await ensureRepo({ provider: 'gitlab', baseUrl: 'https://git.test.local', projectPath: `${MARK}/app` }, 'webhook');
  await pool.query(`UPDATE git_repos SET default_branch = 'main' WHERE id = $1`, [repo.id]);
  repo = { ...repo, defaultBranch: 'main' };
}, 60000);

afterAll(async () => {
  await pool.query('DELETE FROM git_record_deliveries WHERE repo_id = $1', [repo.id]);
  await pool.query('DELETE FROM git_deployments WHERE repo_id = $1', [repo.id]);
  await pool.query('DELETE FROM git_links WHERE repo_id = $1', [repo.id]);
  await pool.query('DELETE FROM git_events WHERE delivery_id LIKE $1', [`${MARK}%`]);
  await pool.query('DELETE FROM record_actions WHERE record_id = ANY($1::bigint[])', [[first, second, third, fourth]]);
  await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [[first, second, third, fourth]]);
  await pool.query('DELETE FROM git_repos WHERE id = $1', [repo.id]);
  await pool.end();
}, 60000);

describe('выкладка проставляет стадию', () => {
  it('повтор после сбоя комментария дописывает ленту ровно один раз', SLOW, async () => {
    await pushMain(D, fourth, 5);
    const comment = vi.spyOn(recordModel, 'addComment').mockRejectedValueOnce(new Error('connection interrupted'));
    try {
      await expect(deploy(D, 'success', 5)).rejects.toThrow('connection interrupted');
      await deploy(D, 'success', 5);
      await deploy(D, 'success', 5);
    } finally {
      comment.mockRestore();
    }
    const result = await pool.query(
      "SELECT count(*)::int AS n FROM record_actions WHERE record_id=$1 AND payload->>'idempotencyKey'=$2",
      [fourth, `git-deployment:${repo.id}:7005:success`]
    );
    expect(result.rows[0].n).toBe(1);
  });

  it('успешная выкладка: «prod · время · хеш» у задачи из этого push-а', SLOW, async () => {
    await pushMain(A, first, 1);
    expect(await deploy(A, 'running', 1)).toMatchObject({ records: [] }); // промежуточное — без стадии
    const res = await deploy(A, 'success', 1);
    expect(res).toMatchObject({ stage: 'prod', records: [first] });
    const d = (await deliveriesOf([first])).get(first)!;
    expect(d[0]).toMatchObject({ stage: 'prod', sha: A.slice(0, 10), failedLast: false });
    expect(d[0]!.deployedAt).toBe('2026-10-22T05:00:00.000Z');
  });

  it('следующая выкладка не трогает уже выложенную задачу; упавшая — пометка, прежняя стадия остаётся', SLOW, async () => {
    await pushMain(B, second, 2);
    const res = await deploy(B, 'failed', 2);
    expect(res).toMatchObject({ records: [second] });
    const all = await deliveriesOf([first, second]);
    expect(all.get(first)![0]).toMatchObject({ sha: A.slice(0, 10), failedLast: false });
    expect(all.get(second)![0]).toMatchObject({ deployedAt: null, failedSha: B.slice(0, 10), failedLast: true });

    const retry = await deploy(B, 'success', 3);
    expect(retry).toMatchObject({ records: [second] });
    expect((await deliveriesOf([second])).get(second)![0]).toMatchObject({ sha: B.slice(0, 10), failedLast: false });
  });

  it('MR влит, push коммита слияния пришёл раньше MR-события — задача всё равно в выкладке', SLOW, async () => {
    // Коммит слияния без ключа в сообщении: задача связана только через MR.
    const payload = {
      object_kind: 'push', ref: 'refs/heads/main', after: C, user_username: 'nobody-in-erp', project: { name: 'app' },
      commits: [{ id: C, message: 'Merge branch feature' }],
    };
    const { id } = await recordDelivery({ deliveryId: `${MARK}-push-c`, eventName: 'Push Hook', payload, repoId: repo.id });
    await handlePush(payload as never, { repo, eventId: id });
    const mr = {
      object_kind: 'merge_request' as const, user: { username: 'nobody-in-erp' }, project: { name: 'app' },
      object_attributes: { iid: 77, title: `Только MR AVA-${third}`, state: 'merged', action: 'merge',
        source_branch: 'x', target_branch: 'main', merge_commit_sha: C },
    };
    const m = await recordDelivery({ deliveryId: `${MARK}-mr-c`, eventName: 'Merge Request Hook', payload: mr, repoId: repo.id });
    await handleMergeRequest(mr, { repo, eventId: m.id });
    const res = await deploy(C, 'success', 4);
    expect(res).toMatchObject({ records: [third] });
  });
});
