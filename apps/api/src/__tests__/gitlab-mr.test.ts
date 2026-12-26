// MR полного цикла, ключ в ветке и пайплайн как флаг (GitLab #164).
//
// Путь задачи по событиям — на живой базе (SLOW); чистые правила — gitlab-mr-rules.test.ts.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { handleMergeRequest, handlePipeline, type GitlabMrEvent } from '../integrations/gitlab-mr.js';
import { handlePush } from '../integrations/gitlab.js';
import { ensureRepo, type GitRepo } from '../git/repos.js';
import { recordGitLinks } from '../git/links.js';
import { latestPipelines } from '../git/pipelines.js';
import { PRESET_GIT_MR_RULES } from '../integrations/gitlab-mr-rules.js';

const MARK = `gitmr${Date.now()}`;
const SLOW = { timeout: 60000 };
let recordId = 0;
const extraRecordIds: number[] = [];
const extraBoardIds: number[] = [];
let repo: GitRepo;

const statusOf = async (id = recordId): Promise<string> => (await pool.query(
  'SELECT s.key FROM records r JOIN statuses s ON s.id = r.status_id WHERE r.id = $1', [id])).rows[0].key;
const comments = async (id = recordId): Promise<number> => (await pool.query(
  `SELECT count(*)::int AS n FROM record_actions WHERE record_id = $1 AND type = 'comment'`, [id])).rows[0].n;

async function createTask(suffix: string): Promise<number> {
  const acc = await accountId();
  const id = Number((await pool.query(
    `INSERT INTO records (account_id, object_type_id, title, status_id)
     SELECT $1, ot.id, $2, (SELECT s.id FROM statuses s WHERE s.status_set_id = ot.status_set_id AND s.key = 'new')
       FROM object_types ot WHERE ot.account_id = $1 AND ot.key = 'task' RETURNING id`,
    [acc, `${MARK} ${suffix}`])).rows[0].id);
  extraRecordIds.push(id);
  return id;
}

async function placeOnBoardWithRules(recId: number, rules: unknown): Promise<number> {
  const acc = await accountId();
  const boardId = Number((await pool.query(
    `INSERT INTO boards (account_id, name, kind, position, git_mr_rules)
     VALUES ($1, $2, 'standard', 0, $3::jsonb) RETURNING id`,
    [acc, `${MARK}-board-${extraBoardIds.length}`, JSON.stringify(rules)],
  )).rows[0].id);
  extraBoardIds.push(boardId);
  const colId = Number((await pool.query(
    `INSERT INTO board_columns (account_id, board_id, name, position, stage, status_key)
     VALUES ($1, $2, 'Бэклог', 0, 'backlog', 'new') RETURNING id`,
    [acc, boardId],
  )).rows[0].id);
  await pool.query(
    `INSERT INTO record_locations (account_id, record_id, board_id, column_id, is_primary)
     VALUES ($1, $2, $3, $4, true)`,
    [acc, recId, boardId, colId],
  );
  return boardId;
}

beforeAll(async () => {
  const acc = await accountId();
  recordId = Number((await pool.query(
    `INSERT INTO records (account_id, object_type_id, title, status_id)
     SELECT $1, ot.id, $2, (SELECT s.id FROM statuses s WHERE s.status_set_id = ot.status_set_id AND s.key = 'new')
       FROM object_types ot WHERE ot.account_id = $1 AND ot.key = 'task' RETURNING id`,
    [acc, `${MARK} задача`])).rows[0].id);
  repo = await ensureRepo({ provider: 'gitlab', baseUrl: 'https://git.test.local', projectPath: `${MARK}/app` }, 'webhook');
  await pool.query(`UPDATE git_repos SET default_branch = 'main' WHERE id = $1`, [repo.id]);
  repo = { ...repo, defaultBranch: 'main' };
}, 60000);

afterAll(async () => {
  const allRecs = [recordId, ...extraRecordIds].filter(Boolean);
  await pool.query('DELETE FROM git_pipelines WHERE repo_id = $1', [repo.id]);
  if (allRecs.length) {
    await pool.query('DELETE FROM git_links WHERE record_id = ANY($1::bigint[])', [allRecs]);
    await pool.query('DELETE FROM record_locations WHERE record_id = ANY($1::bigint[])', [allRecs]);
    await pool.query('DELETE FROM record_actions WHERE record_id = ANY($1::bigint[])', [allRecs]);
    await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [allRecs]);
  }
  if (extraBoardIds.length) {
    await pool.query('DELETE FROM board_columns WHERE board_id = ANY($1::bigint[])', [extraBoardIds]);
    await pool.query('DELETE FROM boards WHERE id = ANY($1::bigint[])', [extraBoardIds]);
  }
  await pool.query('DELETE FROM git_repos WHERE id = $1', [repo.id]);
  await pool.end();
}, 60000);

const mr = (over: Partial<NonNullable<GitlabMrEvent['object_attributes']>>): GitlabMrEvent => ({
  object_kind: 'merge_request',
  user: { username: 'nobody-in-erp' },
  project: { name: 'app' },
  object_attributes: {
    iid: 5, title: `Панель разработки AVA-${recordId}`, source_branch: `feature/AVA-${recordId}-panel`,
    target_branch: 'main', state: 'opened', last_commit: { id: 'a'.repeat(40) }, ...over,
  },
});

describe('путь задачи по событиям GitLab', () => {
  it('ветка с ключом: связь, строка в ленте, «Новая» → «В работе»; повтор молчит', SLOW, async () => {
    const push = {
      object_kind: 'push' as const, ref: `refs/heads/feature/AVA-${recordId}-panel`, after: 'b'.repeat(40),
      user_username: 'nobody-in-erp', project: { name: 'app' },
      commits: [{ id: 'b'.repeat(40), message: 'wip без ссылки' }],
    };
    await handlePush(push, { repo, eventId: null });
    expect(await statusOf()).toBe('in_progress');
    const n = await comments();
    await handlePush(push, { repo, eventId: null });
    expect(await comments()).toBe(n);
    const links = await recordGitLinks(recordId);
    expect(links.branches.map((b) => b.name)).toEqual([`feature/AVA-${recordId}-panel`]);
    expect(links.commits.map((c) => c.fullSha)).toContain('b'.repeat(40)); // коммит ветки — молча
  });

  it('MR открыт → «На проверке»; правка MR не шумит; закрыт — пометка, статус тот же', SLOW, async () => {
    await handleMergeRequest(mr({ action: 'open' }), { repo, eventId: null });
    expect(await statusOf()).toBe('review');
    const n = await comments();
    await handleMergeRequest(mr({ action: 'update', title: `Панель AVA-${recordId} (правка)` }), { repo, eventId: null });
    expect(await comments()).toBe(n);
    await handleMergeRequest(mr({ action: 'close', state: 'closed' }), { repo, eventId: null });
    expect(await statusOf()).toBe('review');
    expect((await recordGitLinks(recordId)).mrs[0]).toMatchObject({ iid: 5, state: 'closed' });
  });

  it('черновик после «На проверке» назад не тянет — только вперёд', SLOW, async () => {
    await handleMergeRequest(mr({ action: 'reopen', draft: true }), { repo, eventId: null });
    expect(await statusOf()).toBe('review');
  });

  it('пайплайн упал — флаг у задачи, статус не меняется; запоздалое «идёт» не затирает', SLOW, async () => {
    const pipe = (status: string) => ({
      object_kind: 'pipeline' as const,
      object_attributes: { id: 9001, ref: `feature/AVA-${recordId}-panel`, sha: 'a'.repeat(40), status, source: 'push' },
      merge_request: { iid: 5 },
    });
    await handlePipeline(pipe('failed'), { repo, eventId: null });
    await handlePipeline(pipe('running'), { repo, eventId: null });
    const latest = (await latestPipelines([recordId])).get(recordId);
    expect(latest).toMatchObject({ id: 9001, status: 'failed', url: `https://git.test.local/${MARK}/app/-/pipelines/9001` });
    expect(await statusOf()).toBe('review');
  });

  it('ссылочные слова (ref/см.) и простое упоминание связывают MR и пишут в ленту, но статус не двигают (#355)', SLOW, async () => {
    const refTaskId = await createTask('ссылочная');
    const resOpen = await handleMergeRequest({
      object_kind: 'merge_request',
      user: { username: 'nobody-in-erp' },
      project: { name: 'app' },
      object_attributes: {
        iid: 201, title: `ref AVA-${refTaskId}: подготовительная правка`, description: `см. AVA-${refTaskId}`,
        source_branch: 'chore/prep', target_branch: 'main', state: 'opened', action: 'open',
      },
    }, { repo, eventId: null });
    expect(resOpen.touched[0]).toMatchObject({ recordId: refTaskId, commented: true, statusTo: null });
    expect(await statusOf(refTaskId)).toBe('new');
    expect((await recordGitLinks(refTaskId)).mrs[0]).toMatchObject({ iid: 201, state: 'opened', resolving: false });

    const resMerge = await handleMergeRequest({
      object_kind: 'merge_request',
      user: { username: 'nobody-in-erp' },
      project: { name: 'app' },
      object_attributes: {
        iid: 201, title: `ref AVA-${refTaskId}: подготовительная правка`,
        source_branch: 'chore/prep', target_branch: 'main', state: 'merged', action: 'merge',
      },
    }, { repo, eventId: null });
    expect(resMerge.touched[0]).toMatchObject({ recordId: refTaskId, commented: true, statusTo: null });
    expect(await statusOf(refTaskId)).toBe('new');
    expect(await comments(refTaskId)).toBe(2);
  });

  it('ждёт все закрывающие MR: слияние первого оставляет статус, слияние последнего двигает в done (#355)', SLOW, async () => {
    const multiId = await createTask('два MR');
    await placeOnBoardWithRules(multiId, PRESET_GIT_MR_RULES);

    const makeEv = (iid: number, title: string, state: 'opened' | 'merged', targetBranch = 'main'): GitlabMrEvent => ({
      object_kind: 'merge_request',
      user: { username: 'nobody-in-erp' },
      project: { name: 'app' },
      object_attributes: {
        iid, title, source_branch: `fix/part-${iid}`, target_branch: targetBranch,
        state, action: state === 'merged' ? 'merge' : 'open',
      },
    });

    // Два закрывающих MR + один ссылочный.
    await handleMergeRequest(makeEv(301, `Fixes AVA-${multiId} часть 1`, 'opened'), { repo, eventId: null });
    expect(await statusOf(multiId)).toBe('review');
    await handleMergeRequest(makeEv(302, `Closes AVA-${multiId} часть 2`, 'opened'), { repo, eventId: null });
    await handleMergeRequest(makeEv(303, `ref AVA-${multiId} заметка`, 'opened'), { repo, eventId: null });

    // Слили первый — второй закрывающий ещё открыт: остаёмся в review, в ленте пояснение.
    const m1 = await handleMergeRequest(makeEv(301, `Fixes AVA-${multiId} часть 1`, 'merged'), { repo, eventId: null });
    expect(m1.touched[0]).toMatchObject({ recordId: multiId, commented: true, statusTo: null });
    expect(await statusOf(multiId)).toBe('review');
    const lastComment = (await pool.query<{ text: string }>(
      `SELECT text FROM record_actions WHERE record_id = $1 AND type = 'comment' ORDER BY id DESC LIMIT 1`,
      [multiId],
    )).rows[0]!.text;
    expect(lastComment).toContain('ожидает слияния остальных открытых');

    // Слили второй — остался только ссылочный !303 (resolving=false): теперь двигаемся в done!
    const m2 = await handleMergeRequest(makeEv(302, `Closes AVA-${multiId} часть 2`, 'merged'), { repo, eventId: null });
    expect(m2.touched[0]).toMatchObject({ recordId: multiId, commented: true, statusTo: 'done' });
    expect(await statusOf(multiId)).toBe('done');
  });

  it('правила доски по веткам (staging, release/*, null) и запрет отката из done (#355)', SLOW, async () => {
    const ruleTaskId = await createTask('правила веток');
    await placeOnBoardWithRules(ruleTaskId, [
      { event: 'draft', branch: '*', statusKey: 'in_progress' },
      { event: 'merged', branch: 'staging', statusKey: 'review' },
      { event: 'merged', branch: 'release/*', statusKey: 'done' },
      { event: 'merged', branch: 'main', statusKey: null },
    ]);

    const send = (iid: number, over: Partial<NonNullable<GitlabMrEvent['object_attributes']>>) =>
      handleMergeRequest({
        object_kind: 'merge_request',
        user: { username: 'nobody-in-erp' },
        project: { name: 'app' },
        object_attributes: {
          iid, title: `Закрывает AVA-${ruleTaskId}`, source_branch: `feat/r-${iid}`,
          target_branch: 'staging', state: 'opened', action: 'open', ...over,
        },
      }, { repo, eventId: null });

    // Черновик → in_progress.
    await send(401, { draft: true, state: 'opened', action: 'open' });
    expect(await statusOf(ruleTaskId)).toBe('in_progress');
    // Merge в staging → review.
    await send(401, { draft: false, state: 'merged', action: 'merge', target_branch: 'staging' });
    expect(await statusOf(ruleTaskId)).toBe('review');
    // Merge в main → statusKey: null («без действия») → остаёмся в review.
    await send(402, { state: 'merged', action: 'merge', target_branch: 'main' });
    expect(await statusOf(ruleTaskId)).toBe('review');
    // Merge в release/2026 → release/* → done.
    await send(403, { state: 'merged', action: 'merge', target_branch: 'release/2026' });
    expect(await statusOf(ruleTaskId)).toBe('done');
    // Новый черновик после done назад не откатывает!
    await send(404, { draft: true, state: 'opened', action: 'open', target_branch: 'staging' });
    expect(await statusOf(ruleTaskId)).toBe('done');
  });
});
