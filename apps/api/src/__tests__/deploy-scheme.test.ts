// Схема выкладки проекта на живой базе (GitLab #383): путь задачи по событиям GitLab для
// проекта с тестом и для проекта «сразу в прод». Чистые правила — dev/deploy-scheme-rules.test.ts.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { handlePush } from '../integrations/gitlab.js';
import { handleDeployment } from '../integrations/gitlab-deploy.js';
import { handleMergeRequest } from '../integrations/gitlab-mr.js';
import { recordDelivery } from '../git/events.js';
import { ensureRepo, type GitRepo } from '../git/repos.js';
import { catchUpLink } from '../git/deployments.js';
import { linkCommit } from '../git/links.js';
import { recordGitPanel } from '../git/panel.js';
import { gitCardSummaries } from '../git/card-summary.js';
import { getDeployScheme, saveDeployScheme, seenEnvironments } from '../dev/deploy-scheme.js';
import type { ReviewOn } from '../dev/deploy-scheme-rules.js';

const MARK = `gitscheme${Date.now()}`;
const SLOW = { timeout: 60000 };
const records: number[] = [];
const repos: number[] = [];
let n = 0;
const sha = (): string => (++n).toString(16).padStart(4, '0').repeat(10);

async function record(type: 'task' | 'project', projectId: number | null = null): Promise<number> {
  const id = Number((await pool.query(
    `INSERT INTO records (account_id, object_type_id, title, project_id, status_id)
     SELECT $1, ot.id, $2, $4, (SELECT s.id FROM statuses s WHERE s.status_set_id = ot.status_set_id AND s.key = 'new')
       FROM object_types ot WHERE ot.account_id = $1 AND ot.key = $3 RETURNING id`,
    [await accountId(), `${MARK} ${type} ${++n}`, type, projectId])).rows[0].id);
  records.push(id);
  return id;
}

/** Проект с репозиторием; основная ветка — main. */
async function project(): Promise<{ id: number; repo: GitRepo }> {
  const id = await record('project');
  const repo = await ensureRepo({ provider: 'gitlab', baseUrl: 'https://git.test.local', projectPath: `${MARK}/app${++n}` }, 'webhook');
  repos.push(repo.id);
  await pool.query(`UPDATE git_repos SET default_branch = 'main' WHERE id = $1`, [repo.id]);
  await pool.query('INSERT INTO project_repos (project_id, repo_id, account_id) VALUES ($1, $2, $3)', [id, repo.id, await accountId()]);
  return { id, repo: { ...repo, defaultBranch: 'main' } };
}

const TEST = { name: 'Тест', kind: 'test', targets: [{ branch: 'test', environment: 'stand-1' }] };
const PROD = { name: 'Прод', kind: 'prod', targets: [{ branch: 'main', environment: 'production' }] };
const scheme = (id: number, stages: unknown[], reviewOn: ReviewOn = 'merged') => saveDeployScheme(id, { enabled: true, reviewOn, stages }, null);

const statusOf = async (id: number): Promise<string> => (await pool.query(
  'SELECT s.key FROM records r JOIN statuses s ON s.id = r.status_id WHERE r.id = $1', [id])).rows[0].key;
const feed = async (id: number): Promise<string> => (await pool.query(
  `SELECT COALESCE(string_agg(text, ' | ' ORDER BY id), '') AS t FROM record_actions WHERE record_id = $1`, [id])).rows[0].t;

async function journal(repo: GitRepo, eventName: string, payload: Record<string, unknown>) {
  const { id } = await recordDelivery({ deliveryId: `${MARK}-${++n}`, eventName, payload, repoId: repo.id });
  return { repo, eventId: id };
}
async function push(repo: GitRepo, branch: string, after: string, commits: Array<{ id: string; message: string }>) {
  const payload = { object_kind: 'push', ref: `refs/heads/${branch}`, after, user_username: 'nobody-in-erp', project: { name: 'app' }, commits };
  return handlePush(payload as never, await journal(repo, 'Push Hook', payload));
}
/** Влить MR задачи: push коммита слияния и событие MR, как их шлёт GitLab. */
async function merge(repo: GitRepo, task: number, branch: string, iid: number): Promise<string> {
  const m = sha();
  await push(repo, branch, m, [{ id: m, message: 'Merge branch' }]);
  await mr(repo, task, branch, iid, 'merged', m);
  return m;
}
async function mr(repo: GitRepo, task: number, target: string, iid: number, state: string, mergeSha: string | null = null) {
  const payload = {
    object_kind: 'merge_request' as const, user: { username: 'nobody-in-erp' }, project: { name: 'app' },
    object_attributes: { iid, title: `Правка, закрывает AVA-${task}`, state, source_branch: 'x', target_branch: target, merge_commit_sha: mergeSha },
  };
  return handleMergeRequest(payload, await journal(repo, 'Merge Request Hook', payload));
}
async function deploy(repo: GitRepo, environment: string, ref: string, commit: string, status = 'success') {
  const payload = {
    object_kind: 'deployment' as const, status, deployment_id: ++n, environment,
    status_changed_at: '2026-12-13T05:00:00Z', sha: commit, ref, project: { name: 'app' },
  };
  return handleDeployment(payload, await journal(repo, 'Deployment Hook', payload));
}
/** Этапы схемы, куда код задачи уже выложен. */
async function passed(task: number): Promise<string[]> {
  const panel = await recordGitPanel(task);
  return (panel.deployScheme?.stages ?? []).filter((s) => panel.deliveries.some((d) => d.stageId === s.id && d.deployedAt)).map((s) => s.name);
}

afterAll(async () => {
  for (const t of ['git_record_deliveries', 'git_deployments', 'git_links']) await pool.query(`DELETE FROM ${t} WHERE repo_id = ANY($1::bigint[])`, [repos]);
  await pool.query('DELETE FROM git_events WHERE delivery_id LIKE $1', [`${MARK}%`]);
  await pool.query('DELETE FROM record_actions WHERE record_id = ANY($1::bigint[])', [records]);
  await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [[...records].reverse()]);
  await pool.query('DELETE FROM git_repos WHERE id = ANY($1::bigint[])', [repos]);
  await pool.end();
}, 60000);

describe('проект с тестовым окружением', () => {
  let p: { id: number; repo: GitRepo };
  beforeAll(async () => {
    p = await project();
    await scheme(p.id, [TEST, PROD]);
  }, 60000);

  it('тест из своей ветки, затем прод: этапы видны сразу, «Готово» не ставится', SLOW, async () => {
    const task = await record('task', p.id);
    expect((await recordGitPanel(task)).deployScheme?.stages.map((s) => s.name)).toEqual(['Тест', 'Прод']);

    await mr(p.repo, task, 'test', 1, 'opened');
    expect(await statusOf(task)).toBe('in_progress');
    const merged = await merge(p.repo, task, 'test', 1);
    expect(await statusOf(task)).toBe('review');

    expect(await deploy(p.repo, 'stand-1', 'test', merged)).toMatchObject({ records: [task] });
    expect(await passed(task)).toEqual(['Тест']);
    // Окружение названо по-своему, но доска знает, что это тест.
    expect((await gitCardSummaries([task])).get(task)?.stages).toEqual(['test']);
    expect(await feed(task)).toContain('Выложено на Тест');

    // Выпуск: тест влит в main, в push-е только голова теста и само слияние; прод — по тегу.
    const other = await record('task', p.id);
    await merge(p.repo, other, 'test', 2);
    const late = await merge(p.repo, await record('task', p.id), 'test', 3);
    const release = sha();
    await push(p.repo, 'main', release, [{ id: late, message: 'Merge branch' }, { id: release, message: 'Merge branch test' }]);
    const afterRelease = await record('task', p.id);
    await merge(p.repo, afterRelease, 'test', 4);
    await deploy(p.repo, 'production', 'v1.0.0', release);
    expect(await passed(task)).toEqual(['Тест', 'Прод']);
    expect(await passed(other)).toEqual(['Прод']); // на тест его выкладки не было
    expect(await passed(afterRelease)).toEqual([]);
    expect(await statusOf(task)).toBe('review');
    expect(await feed(task)).toContain('задачу можно закрыть');
  });

  it('коммит с «fixes»: в своей ветке — «В работе», доехал до тестовой — «На проверке»', SLOW, async () => {
    const task = await record('task', p.id);
    const c = { id: sha(), message: `fix: правка\n\nfixes AVA-${task}` };
    await push(p.repo, 'feature/x', c.id, [c]);
    expect(await statusOf(task)).toBe('in_progress');
    await push(p.repo, 'test', c.id, [c]);
    expect(await statusOf(task)).toBe('review');
  });

  it('приложенный руками коммит догоняет стадию по ветке этапа', SLOW, async () => {
    const task = await record('task', p.id);
    const c = sha();
    await push(p.repo, 'test', c, [{ id: c, message: 'без ключа' }]);
    await deploy(p.repo, 'stand-1', 'test', c);
    await linkCommit({ recordId: task, repoId: p.repo.id, sha: c, source: 'manual' });
    await catchUpLink(task, p.repo.id, c);
    expect(await passed(task)).toEqual(['Тест']);
  });

  it('правило «выложен на тест»: слияние не двигает, выкладка двигает только законченное', SLOW, async () => {
    const q = await project();
    await scheme(q.id, [TEST, PROD], 'deployed');
    const done = await record('task', q.id);
    const mentioned = await record('task', q.id);
    await merge(q.repo, done, 'test', 1);
    const c = { id: sha(), message: `wip AVA-${mentioned}` };
    await push(q.repo, 'test', c.id, [c]);
    expect([await statusOf(done), await statusOf(mentioned)]).toEqual(['in_progress', 'in_progress']);
    await deploy(q.repo, 'stand-1', 'test', c.id, 'failed');
    expect(await statusOf(done)).toBe('in_progress');
    await deploy(q.repo, 'stand-1', 'test', c.id);
    expect([await statusOf(done), await statusOf(mentioned)]).toEqual(['review', 'in_progress']);
    expect(await passed(mentioned)).toEqual(['Тест']);
    expect([(await recordGitPanel(done)).workFinished, (await recordGitPanel(mentioned)).workFinished]).toEqual([true, false]);
  });

  it('схему завели позже выкладок: стадия находится, лента старых задач молчит', SLOW, async () => {
    const q = await project();
    const old = await record('task', q.id);
    const first = await merge(q.repo, old, 'test', 1);
    await deploy(q.repo, 'stand-1', 'test', first);
    await scheme(q.id, [TEST, PROD]);
    const fresh = await record('task', q.id);
    const second = await merge(q.repo, fresh, 'test', 2);
    const before = await feed(old);
    await deploy(q.repo, 'stand-1', 'test', second);
    expect(await passed(old)).toEqual(['Тест']);
    expect(await feed(old)).toBe(before);
    expect(await feed(fresh)).toContain('Выложено на Тест');
  });
});

describe('проект «сразу в прод»', () => {
  it('один этап: влит в main — «На проверке», выложен — основание закрыть', SLOW, async () => {
    const p = await project();
    await scheme(p.id, [PROD]);
    const task = await record('task', p.id);
    expect((await recordGitPanel(task)).deployScheme?.stages.map((s) => s.name)).toEqual(['Прод']);
    await merge(p.repo, task, 'feature/big', 1);
    expect(await statusOf(task)).toBe('in_progress'); // влит не в ветку этапа
    const merged = await merge(p.repo, task, 'main', 2);
    expect(await statusOf(task)).toBe('review');
    await deploy(p.repo, 'production', 'main', merged);
    expect(await passed(task)).toEqual(['Прод']);
    expect(await statusOf(task)).toBe('review');
  });
});

describe('без схемы и с выключенной', () => {
  it('всё как раньше: открытый MR — «На проверке», этапов в ответе нет', SLOW, async () => {
    const p = await project();
    await saveDeployScheme(p.id, { enabled: false, stages: [TEST, PROD] }, null);
    const task = await record('task', p.id);
    await mr(p.repo, task, 'куда-угодно', 1, 'opened');
    expect(await statusOf(task)).toBe('review');
    const merged = await merge(p.repo, task, 'main', 1);
    expect(await deploy(p.repo, 'production', 'main', merged)).toMatchObject({ stage: 'prod', records: [task] });
    const panel = await recordGitPanel(task);
    expect(panel.deployScheme).toBeNull();
    expect(panel.deliveries).toMatchObject([{ environment: 'production', stage: 'prod', stageId: null }]);
    expect(await feed(task)).toContain('Выложено на prod');
  });
});

describe('сохранение схемы', () => {
  it('номера этапов переживают правку; чужой репозиторий и устаревший этап — отказ', SLOW, async () => {
    const p = await project();
    const other = await project();
    expect(await getDeployScheme(p.id)).toBeNull();
    const first = (await scheme(p.id, [TEST, PROD]))!;
    const [test, prod] = first.stages;
    const next = (await scheme(p.id, [
      { name: 'Предпрод', kind: 'preprod', targets: [{ branch: 'pre', environment: 'pre' }] },
      { ...test, targets: [...test!.targets, { repoId: p.repo.id, branch: 'dev', environment: 'dev' }] }, prod,
    ], 'opened'))!;
    expect(next.reviewOn).toBe('opened');
    expect(next.stages.map((s) => s.name)).toEqual(['Предпрод', 'Тест', 'Прод']);
    expect(next.stages.slice(1).map((s) => s.id)).toEqual([test!.id, prod!.id]);
    expect(next.stages[1]!.targets).toHaveLength(2);

    await expect(scheme(p.id, [{ ...TEST, targets: [{ repoId: other.repo.id, branch: 'a', environment: 'b' }] }]))
      .rejects.toMatchObject({ status: 400 });
    await expect(scheme(other.id, [prod])).rejects.toMatchObject({ status: 409 });
    await expect(scheme(await record('task'), [PROD])).rejects.toMatchObject({ status: 404 });
  });

  it('подсказывает окружения, которые GitLab уже присылал', SLOW, async () => {
    const p = await project();
    const c = sha();
    await push(p.repo, 'dev', c, [{ id: c, message: 'x' }]);
    await deploy(p.repo, 'development/front', 'dev', c);
    expect(await seenEnvironments(p.id)).toMatchObject([{ repoId: p.repo.id, environment: 'development/front', branch: 'dev' }]);
  });
});
