// «Код и выкладка» на живой базе (GitLab #394): где стоит код, кому он виден и сколько
// стоит чтение большого журнала. Чистые правила — src/dev/code-path-rules.test.ts.
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { bypassConnect, bypassQuery, pool, runWithAccount } from '../src/db.js';
import { readCodePath, type CodePath } from '../src/dev/code-path.js';
import type { Viewer } from '../src/records.js';

const MARK = `CODE394_${Date.now()}`;
const SLOW = { timeout: 120_000 };
const HOUR = 3_600_000;
const ZERO = '0'.repeat(40);
const sha = (): string => randomBytes(20).toString('hex');
const ago = (hours: number): Date => new Date(Date.now() - hours * HOUR);

let acc = 0;
let lead: Viewer;
/** Наблюдатель проекта: видит его, но не вправе менять. */
let dev: Viewer;
/** Рядовой участник: менять проект сегодня вправе любой сотрудник с доступом, кроме наблюдателя. */
let mate: Viewer;
let outside: Viewer;
let stranger: Viewer;
/** Постановщик всех задач: сам он в проект не допущен, поэтому причастностью никто ничего не видит. */
let author = 0;
let taskType = 0;
let projectType = 0;
let project = 0;
let closed = 0;
let repo = 0;
let stages: number[] = [];
const statuses = new Map<string, number>();
const t: Record<string, number> = {};
let ext = 1000;

const one = async (sql: string, params: unknown[]): Promise<number> => Number((await bypassQuery<{ id: string }>(sql, params)).rows[0]!.id);

async function makeProject(name: string, owner: number, mode: 'private' | 'selected', guests: number[] = []): Promise<number> {
  const id = await one('INSERT INTO records (account_id, object_type_id, title, author_id) VALUES ($1,$2,$3,$4) RETURNING id', [acc, projectType, `${MARK} ${name}`, owner]);
  await bypassQuery('INSERT INTO project_access (project_id, account_id, mode, owner_id) VALUES ($1,$2,$3,$4)', [id, acc, mode, owner]);
  for (const u of guests) await bypassQuery('INSERT INTO project_access_users (project_id, user_id, account_id) VALUES ($1,$2,$3)', [id, u, acc]);
  return id;
}
async function makeRepo(projectId: number, path: string): Promise<number> {
  const id = await one(`INSERT INTO git_repos (account_id, base_url, project_path, default_branch) VALUES ($1,'https://git.test.local',$2,'main') RETURNING id`, [acc, `${MARK}/${path}`]);
  await bypassQuery('INSERT INTO project_repos (project_id, repo_id, account_id) VALUES ($1,$2,$3)', [projectId, id, acc]);
  return id;
}
async function makeScheme(projectId: number, list: Array<[name: string, kind: string, branch: string, environment: string]>, enabled = true): Promise<number[]> {
  await bypassQuery('INSERT INTO project_deploy_schemes (project_id, account_id, enabled) VALUES ($1,$2,$3)', [projectId, acc, enabled]);
  const out: number[] = [];
  for (const [i, [name, kind, branch, environment]] of list.entries()) {
    const id = await one('INSERT INTO project_deploy_stages (project_id, account_id, position, name, kind) VALUES ($1,$2,$3,$4,$5) RETURNING id', [projectId, acc, i, name, kind]);
    await bypassQuery('INSERT INTO project_deploy_targets (stage_id, account_id, branch, environment) VALUES ($1,$2,$3,$4)', [id, acc, branch, environment]);
    out.push(id);
  }
  return out;
}
async function task(name: string, projectId = project): Promise<number> {
  const id = await one('INSERT INTO records (account_id, object_type_id, title, status_id, author_id, project_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
    [acc, taskType, name, statuses.get('in_progress'), author, projectId]);
  t[name] = id;
  return id;
}
async function event(repoId: number, kind: string, payload: Record<string, unknown>, at: Date, applied = true): Promise<number> {
  return one(
    `INSERT INTO git_events (account_id, repo_id, delivery_id, event_kind, event_name, payload, received_at, applied_at)
     VALUES ($1,$2,$3,$4,$4,$5::jsonb,$6, CASE WHEN $7::boolean THEN now() END) RETURNING id`,
    [acc, repoId, `${MARK}-${sha()}`, kind, JSON.stringify({ object_kind: kind, ...payload }), at, applied]);
}
async function push(repoId: number, branch: string, shas: string[], hours: number, before = ZERO): Promise<number> {
  return event(repoId, 'push', {
    ref: `refs/heads/${branch}`, before, after: shas.at(-1) ?? ZERO, user_name: 'Разработчик', total_commits_count: shas.length,
    commits: shas.map((id) => ({ id, title: `правка ${branch}`, message: `правка ${branch}` })),
  }, ago(hours));
}
async function mr(repoId: number, iid: number, over: Record<string, unknown>, hours: number): Promise<number> {
  return event(repoId, 'merge_request', {
    user: { name: 'Разработчик' }, reviewers: [{ name: 'Ревьюер' }],
    object_attributes: {
      iid, title: `MR ${iid}`, state: 'opened', action: 'open', draft: false, target_branch: 'test', source_branch: `feature/mr-${iid}`,
      created_at: ago(hours).toISOString(), updated_at: ago(hours).toISOString(), last_commit: { id: sha(), title: 'правка' }, ...over,
    },
  }, ago(hours));
}
async function link(record: number, repoId: number, kind: string, ref: string, hours = 100): Promise<number> {
  return one(`INSERT INTO git_links (account_id, record_id, repo_id, kind, ref, source, created_at) VALUES ($1,$2,$3,$4,$5,'webhook',$6) RETURNING id`,
    [acc, record, repoId, kind, ref, ago(hours)]);
}
async function deploy(repoId: number, environment: string, commit: string, pushEvent: number | null, hours: number, over: { status?: string; ref?: string } = {}): Promise<number> {
  return one(
    `INSERT INTO git_deployments (account_id, repo_id, external_id, environment, status, sha, ref, push_event_id, status_changed_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [acc, repoId, ++ext, environment, over.status ?? 'success', commit, over.ref ?? 'main', pushEvent, ago(hours)]);
}
async function delivered(record: number, repoId: number, environment: string, deployment: number, pushEvent: number, hours: number): Promise<void> {
  await bypassQuery(
    `INSERT INTO git_record_deliveries (account_id, record_id, repo_id, environment, stage, deployment_id, deployed_at, push_event_id)
     VALUES ($1,$2,$3,$4,'x',$5,$6,$7)`, [acc, record, repoId, environment, deployment, ago(hours), pushEvent]);
}
async function pipeline(repoId: number, status: string, ref: string, hours: number, mrIid: number | null = null): Promise<number> {
  const id = ++ext;
  await bypassQuery('INSERT INTO git_pipelines (account_id, repo_id, external_id, ref, sha, status, mr_iid, started_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
    [acc, repoId, id, ref, sha(), status, mrIid, ago(hours)]);
  return id;
}

const read = (viewer: Viewer, id = project): Promise<CodePath> => runWithAccount(acc, () => readCodePath(id, viewer));
/** Клиента в закрытый проект поимённо не пускают: он видит открытый, в котором участвует. */
async function readOutside(): Promise<CodePath> {
  await bypassQuery("UPDATE project_access SET mode='all' WHERE project_id=$1", [project]);
  try { return await read(outside); } finally {
    await bypassQuery("UPDATE project_access SET mode='selected' WHERE project_id=$1", [project]);
  }
}
const branchNames = (p: CodePath): string[] => p.branches.items.map((b) => b.name).sort();
const iids = (p: CodePath): number[] => p.mrs.items.map((m) => m.iid).sort((a, b) => a - b);

beforeAll(async () => {
  acc = await one(`INSERT INTO accounts (name, timezone) VALUES ($1, 'Europe/Moscow') RETURNING id`, [MARK]);
  const user = async (login: string, isStaff = true): Promise<Viewer> => ({
    userId: await one('INSERT INTO users (account_id, login, name, role, kind) VALUES ($1,$2,$3,$4,$5) RETURNING id', [acc, `${MARK}-${login}`, login, 'member', isStaff ? 'staff' : 'client']),
    role: 'member', isStaff,
  });
  lead = await user('lead');
  dev = await user('dev');
  mate = await user('mate');
  outside = await user('outside', false);
  stranger = await user('stranger');
  author = stranger.userId;
  const set = await one('INSERT INTO status_sets (account_id, name) VALUES ($1,$2) RETURNING id', [acc, MARK]);
  for (const [i, [key, active]] of ([['in_progress', true], ['done', false]] as const).entries()) {
    statuses.set(key, await one('INSERT INTO statuses (status_set_id, key, name, active, is_initial, position) VALUES ($1,$2,$2,$3,$4,$5) RETURNING id', [set, key, active, i === 0, i]));
  }
  taskType = await one(`INSERT INTO object_types (account_id, key, name, base, status_set_id) VALUES ($1,'task','Задача','task',$2) RETURNING id`, [acc, set]);
  projectType = await one(`INSERT INTO object_types (account_id, key, name, base) VALUES ($1,'project','Проект','project') RETURNING id`, [acc]);

  project = await makeProject('проект', lead.userId, 'selected', [dev.userId, mate.userId]);
  await bypassQuery("INSERT INTO record_assignees (record_id, user_id, role) VALUES ($1,$2,'auditor')", [project, dev.userId]);
  await bypassQuery("INSERT INTO record_assignees (record_id, user_id, role) VALUES ($1,$2,'participant')", [project, outside.userId]);
  closed = await makeProject('закрытый', stranger.userId, 'private');
  repo = await makeRepo(project, 'app');
  stages = await makeScheme(project, [['Тест', 'test', 'test', 'stand-1'], ['Прод', 'prod', 'main', 'production']]);

  for (const name of ['в ветке', 'на ревью', 'на тесте', 'на проде', 'ждёт выкладки', 'мешает']) await task(name);
  await task('закрытая', closed);
  await bypassQuery("INSERT INTO record_links (from_id, to_id, kind) VALUES ($1,$2,'blocks')", [t['мешает'], t['на ревью']]);
  await task('мешает из закрытого', closed);
  await bypassQuery("INSERT INTO record_links (from_id, to_id, kind) VALUES ($1,$2,'depends')", [t['на ревью'], t['мешает из закрытого']]);

  // Ветки: своя, ничья, чужая закрытая, удалённая.
  await push(repo, 'feature/mine', [sha(), sha()], 50);
  await link(t['в ветке']!, repo, 'branch', 'feature/mine');
  await push(repo, 'feature/orphan', [sha()], 40);
  await push(repo, 'feature/secret', [sha()], 30);
  await link(t['закрытая']!, repo, 'branch', 'feature/secret');
  await push(repo, 'feature/gone', [sha()], 30);
  await push(repo, 'feature/gone', [], 29, sha());

  // MR: с задачей, ничей, закрытый, выпуск.
  await mr(repo, 1, {}, 90);
  await link(t['на ревью']!, repo, 'mr', '1');
  await mr(repo, 2, { draft: true }, 10);
  await mr(repo, 3, {}, 10);
  await link(t['закрытая']!, repo, 'mr', '3');
  await mr(repo, 4, { source_branch: 'test', target_branch: 'main' }, 5);

  // Этапы: одна задача на тесте, одна уже на проде, один MR влит и не выложен.
  const atProd = sha();
  const atTest = sha();
  const merged = sha();
  const p1 = await push(repo, 'test', [atProd], 80);
  const p2 = await push(repo, 'test', [atTest], 60);
  await mr(repo, 5, { state: 'merged', action: 'merge', merge_commit_sha: merged }, 2);
  await link(t['ждёт выкладки']!, repo, 'mr', '5');
  await push(repo, 'test', [merged], 2);
  const m1 = await push(repo, 'main', [sha()], 70);
  const m2 = await push(repo, 'main', [sha()], 65);
  const d1 = await deploy(repo, 'stand-1', atProd, p1, 79, { ref: 'test' });
  const d2 = await deploy(repo, 'stand-1', atTest, p2, 59, { ref: 'test' });
  await delivered(t['на проде']!, repo, 'stand-1', d1, p1, 79);
  await delivered(t['на тесте']!, repo, 'stand-1', d2, p2, 59);
  await delivered(t['закрытая']!, repo, 'stand-1', (await deploy(repo, 'stand-1', atTest, p2, 58, { ref: 'test' })), p2, 58);
  const prod1 = await deploy(repo, 'production', sha(), m1, 69);
  await link(t['на проде']!, repo, 'mr', '50', 89);
  await delivered(t['на проде']!, repo, 'production', prod1, m1, 69);
  await deploy(repo, 'production', sha(), m2, 64);
  await deploy(repo, 'production', sha(), m1, 63); // вернули прежнюю версию
  await deploy(repo, 'production', sha(), null, 1, { status: 'failed' });
  await deploy(repo, 'review/secret-feature', sha(), null, 3, { ref: 'feature/secret' });

  // Ветку закрытой задачи успели собрать и выложить на этап, самой ветки в журнале уже нет.
  await link(t['закрытая']!, repo, 'branch', 'feature/secret-old');
  await deploy(repo, 'production', sha(), null, 62, { status: 'failed', ref: 'feature/secret-old' });
  await pipeline(repo, 'running', 'feature/secret-old', 3);

  // Сборки: идёт у MR, упала у ничьей ветки, потеряна у своей.
  const running = await pipeline(repo, 'running', 'feature/mr-1', 1, 1);
  await event(repo, 'build', { build_id: 1, pipeline_id: running, build_name: 'unit', build_status: 'running', runner: { description: 'runner-1' } }, ago(1));
  await pipeline(repo, 'failed', 'feature/orphan', 2);
  await pipeline(repo, 'running', 'feature/mine', 48);
  await event(repo, 'push', { ref: 'refs/tags/v1', after: sha(), commits: [] }, ago(0.5), false);
}, 120_000);

afterAll(async () => {
  // Записи замера — без проверок внешних ключей: их тысячи, и всё, что на них ссылается, создал сам тест.
  const c = await bypassConnect();
  try {
    await c.query('BEGIN');
    await c.query('SET LOCAL session_replication_role = replica');
    await c.query('DELETE FROM record_assignees WHERE record_id IN (SELECT id FROM records WHERE account_id=$1)', [acc]);
    for (const table of ['git_record_deliveries', 'git_deployments', 'git_links', 'git_pipelines', 'git_events', 'project_repos', 'git_repos',
      'project_deploy_targets', 'project_deploy_stages', 'project_deploy_schemes', 'project_code', 'project_access_users', 'project_access']) {
      await c.query(`DELETE FROM ${table} WHERE account_id=$1`, [acc]);
    }
    await c.query('DELETE FROM record_links WHERE from_id IN (SELECT id FROM records WHERE account_id=$1)', [acc]);
    await c.query('DELETE FROM records WHERE account_id=$1', [acc]);
    await c.query('COMMIT');
  } finally {
    c.release();
  }
  await bypassQuery('DELETE FROM object_types WHERE account_id=$1', [acc]);
  await bypassQuery('DELETE FROM status_sets WHERE account_id=$1', [acc]);
  await bypassQuery('DELETE FROM users WHERE account_id=$1', [acc]);
  await bypassQuery('DELETE FROM accounts WHERE id=$1', [acc]);
  await pool.end();
}, 120_000);

describe('где стоит код', () => {
  it('ветки: своя и ничья; удалённая, общая и ушедшая на ревью не показаны', SLOW, async () => {
    const p = await read(lead);
    expect(branchNames(p)).toEqual(['feature/mine', 'feature/orphan']);
    expect(p.branches.items.find((b) => b.name === 'feature/mine')).toMatchObject({ commits: 2, orphan: false, taskIds: [t['в ветке']], author: 'Разработчик' });
    const orphan = p.branches.items.find((b) => b.name === 'feature/orphan')!;
    expect(orphan).toMatchObject({ orphan: true, taskIds: [] });
    expect(orphan.head?.url).toMatch(/^https:\/\/git\.test\.local\/.+\/-\/commit\/[0-9a-f]{40}$/);
  });

  it('ревью: ждущие дольше — первыми, черновик — последним, выпуск отмечен; у задачи виден блокер', SLOW, async () => {
    const p = await read(lead);
    expect(p.mrs.items.map((m) => m.iid)).toEqual([1, 4, 2]);
    expect(p.mrs.items[0]).toMatchObject({ taskIds: [t['на ревью']], reviewers: ['Ревьюер'], release: false, build: { status: 'running' } });
    expect(p.mrs.items[1]).toMatchObject({ release: true, target: 'main' });
    expect(p.tasks.find((x) => x.id === t['на ревью'])).toMatchObject({ title: 'на ревью', statusKey: 'in_progress', open: true, blockers: 1 });
  });

  it('сборки: идущая с раннером, упавшая и отдельно потерянная', SLOW, async () => {
    const p = await read(lead);
    expect(p.builds.items.map((b) => [b.status, b.lost])).toEqual([['running', false], ['failed', false], ['running', true]]);
    expect(p.builds.items[0]).toMatchObject({ mrIid: 1, taskIds: [t['на ревью']], jobs: [{ name: 'unit', status: 'running', runner: 'runner-1' }] });
    expect(p.builds.items[1]).toMatchObject({ orphan: true });
  });

  it('этапы — из схемы: что стоит, чья работа ждёт дальше и что влито, но не выложено', SLOW, async () => {
    const p = await read(lead);
    expect(p.stages.map((s) => [s.id, s.name])).toEqual([[stages[0], 'Тест'], [stages[1], 'Прод']]);
    const [test, prod] = p.stages;
    // Прод вернули на версию, в которой «на проде» есть: на тесте она уже не ждёт.
    expect(test!.tasks.map((x) => x.id)).toEqual([t['на тесте']]);
    expect(test!.waiting?.items.map((m) => m.iid)).toEqual([5]);
    expect(test!.targets[0]).toMatchObject({ environment: 'stand-1', branch: 'test', current: { ref: 'test' }, latest: null });
    expect(prod!.tasks).toEqual([]);
    expect(prod!.targets[0]).toMatchObject({ current: { rollback: true }, latest: { status: 'failed' } });
  });

  it('история и числа за 30 дней; связь с GitLab', SLOW, async () => {
    const p = await read(lead);
    expect(p.history!.items[0]).toMatchObject({ status: 'failed', environment: 'production' });
    expect(p.history!.items.filter((d) => d.rollback)).toHaveLength(1);
    expect(p.stats).toMatchObject({ days: 30, deployments: 3, rollbacks: 1, failed: 2, reviewHours: 0, toProdHours: 20 });
    expect(p.link).toMatchObject({ pending: 1, failed: 0 });
    expect(Date.now() - Date.parse(p.link!.lastEventAt!)).toBeLessThan(2 * HOUR);
    expect(p.journalSince).toBeNull();
  });

  it('прод вернули на версию без задачи — задача снова ждёт на тесте', SLOW, async () => {
    // Журнал нумерует события по приходу: «старее» — меньший номер.
    const first = await one('SELECT min(push_event_id) AS id FROM git_deployments WHERE repo_id=$1 AND environment=$2', [repo, 'production']);
    const back = await deploy(repo, 'production', sha(), first - 1, 0.1);
    try {
      expect((await read(lead)).stages[0]!.tasks.map((x) => x.id)).toEqual([t['на проде'], t['на тесте']]);
    } finally {
      await bypassQuery('DELETE FROM git_deployments WHERE id=$1', [back]);
    }
  });

  it('привязанный к задаче коммит убирает ветку из ничьих', SLOW, async () => {
    const head = (await read(lead)).branches.items.find((b) => b.name === 'feature/orphan')!.head!.url.split('/').at(-1)!;
    const id = await link(t['в ветке']!, repo, 'commit', head);
    try {
      expect((await read(dev)).branches.items.find((b) => b.name === 'feature/orphan')).toMatchObject({ orphan: false, taskIds: [t['в ветке']] });
    } finally {
      await bypassQuery('DELETE FROM git_links WHERE id=$1', [id]);
    }
  });
});

describe('кому это видно', () => {
  it('нет доступа к проекту — 404, а не пустой экран', SLOW, async () => {
    await expect(read(stranger)).rejects.toMatchObject({ status: 404 });
  });

  it('наблюдатель видит код открытых ему задач; ничей — нет, и связать его нечем', SLOW, async () => {
    const p = await read(dev);
    expect(p.canManage).toBe(false);
    expect(branchNames(p)).toEqual(['feature/mine']);
    expect(iids(p)).toEqual([1]);
    expect(p.builds.items.every((b) => !b.orphan)).toBe(true);
    expect([...p.branches.items, ...p.mrs.items].every((x) => x.head === null)).toBe(true);
    expect(p.link).toMatchObject({ pending: null, failed: null, apiToken: null });
    expect(p.history!.items.length).toBeGreaterThan(0);
  });

  it('код закрытой задачи не выдаёт себя никому — ни именем, ни окружением, ни числом', SLOW, async () => {
    for (const p of [await read(lead), await read(dev), await readOutside(), await read({ ...dev, role: 'owner' })]) {
      const json = JSON.stringify(p);
      expect(json).not.toContain('secret');
      expect(json).not.toContain('закрыт');
      expect(p.mrs.items.some((m) => m.iid === 3)).toBe(false);
      expect(p.tasks.some((x) => x.id === t['закрытая'])).toBe(false);
    }
  });

  it('участник, который вправе менять проект, видит и ничей код', SLOW, async () => {
    const p = await read(mate);
    expect([p.canManage, branchNames(p)]).toEqual([true, ['feature/mine', 'feature/orphan']]);
  });

  it('репозиторий есть и в закрытом проекте — ничей код в нём видит только тот, кто ведёт репозитории', SLOW, async () => {
    await bypassQuery('INSERT INTO project_repos (project_id, repo_id, account_id) VALUES ($1,$2,$3)', [closed, repo, acc]);
    try {
      const p = await read(lead);
      expect([branchNames(p), iids(p)]).toEqual([['feature/mine'], [1]]);
      expect(branchNames(await read({ ...dev, role: 'owner' }))).toEqual(['feature/mine', 'feature/orphan']);
    } finally {
      await bypassQuery('DELETE FROM project_repos WHERE project_id=$1 AND repo_id=$2', [closed, repo]);
    }
  });

  it('блокеры: задача закрытого проекта в счёт не идёт, пока проект закрыт', SLOW, async () => {
    const blockers = async (viewer: Viewer): Promise<number | undefined> =>
      (await read(viewer)).tasks.find((x) => x.id === t['на ревью'])?.blockers;
    // mate видит соседнюю задачу только через допуск в проект: область чтения обязана знать и о блокерах.
    expect([await blockers(lead), await blockers(mate), await blockers({ ...dev, role: 'owner' })]).toEqual([1, 1, 1]);
    // Владелец закрытого проекта, которого пустили и сюда, видит оба.
    await bypassQuery('INSERT INTO project_access_users (project_id, user_id, account_id) VALUES ($1,$2,$3)', [project, stranger.userId, acc]);
    try {
      expect(await blockers(stranger)).toBe(2);
      expect(await blockers({ ...stranger, role: 'owner' })).toBe(2);
    } finally {
      await bypassQuery('DELETE FROM project_access_users WHERE project_id=$1 AND user_id=$2', [project, stranger.userId]);
    }
  });

  it('владелец аккаунта ведёт репозитории и ничей код видит', SLOW, async () => {
    const p = await read({ ...dev, role: 'owner' });
    expect(p.canManage).toBe(true);
    expect(branchNames(p)).toEqual(['feature/mine', 'feature/orphan']);
  });

  it('внешний участник: только код видимых задач, без людей, окружений, истории и связи', SLOW, async () => {
    await expect(read(outside)).rejects.toMatchObject({ status: 404 });
    const p = await readOutside();
    expect(branchNames(p)).toEqual(['feature/mine']);
    expect(iids(p)).toEqual([1]);
    expect([p.history, p.stats, p.link, p.canManage]).toEqual([null, null, null, false]);
    expect(p.stages.map((s) => s.targets)).toEqual([[], []]);
    expect(p.stages[0]!.tasks.map((x) => x.id)).toEqual([t['на тесте']]);
    const json = JSON.stringify(p);
    for (const word of ['Разработчик', 'Ревьюер', 'runner-1', 'stand-1']) expect(json).not.toContain(word);
  });
});

describe('схема выкладки', () => {
  it('нет репозиториев и схемы — пустой ответ, а не ошибка', SLOW, async () => {
    const p = await read(lead, await makeProject('пустой', lead.userId, 'private'));
    expect(p).toMatchObject({ repos: [], scheme: 'none', stages: [], stats: null, canManage: true });
  });

  it('предпрод — обычный этап, выключенная схема этапов не даёт, а история остаётся', SLOW, async () => {
    const id = await makeProject('предпрод', lead.userId, 'private');
    const r = await makeRepo(id, 'pre');
    await makeScheme(id, [['Предпрод', 'preprod', 'main', 'staging'], ['Прод', 'prod', 'main', 'production']]);
    let p = await read(lead, id);
    expect(p.stages.map((s) => s.kind)).toEqual(['preprod', 'prod']);
    // Выкладок не было: «влито, не выложено» неизвестно, а не ноль.
    expect(p.stages[0]).toMatchObject({ waiting: null, targets: [{ current: null, latest: null }] });
    await deploy(r, 'production', sha(), null, 1);
    await bypassQuery('UPDATE project_deploy_schemes SET enabled=false WHERE project_id=$1', [id]);
    p = await read(lead, id);
    expect([p.scheme, p.stages.length, p.history!.total, p.stats!.deployments]).toEqual(['off', 0, 1, 1]);
  });

  it('схема продукта: кто видит продукт — этапы и его название; остальным ответ как без продукта; запросов столько же', SLOW, async () => {
    const product = await makeProject('продукт-тайна', lead.userId, 'private');
    await makeScheme(product, [['Полигон', 'test', 'test', 'stand-1'], ['Боевой', 'prod', 'main', 'production']]);
    const id = await makeProject('пилот', lead.userId, 'selected', [dev.userId, mate.userId]);
    const join = (projectId: number, root: boolean, parent: number | null) => bypassQuery(
      `INSERT INTO project_code (project_id, account_id, code_mode, is_product_root, parent_project_id) VALUES ($1,$2,'gitlab',$3,$4)`, [projectId, acc, root, parent]);
    await join(product, true, null);
    await join(id, false, product);
    const setParent = (parent: number | null) => bypassQuery('UPDATE project_code SET parent_project_id=$2 WHERE project_id=$1', [id, parent]);
    const r = await makeRepo(id, 'pilot');
    const onStage = await task('пилот на полигоне', id);
    const commit = sha();
    const pushed = await push(r, 'test', [commit], 10);
    await link(onStage, r, 'commit', commit);
    await delivered(onStage, r, 'stand-1', await deploy(r, 'stand-1', commit, pushed, 9, { ref: 'test' }), pushed, 9);

    const seen = await read(lead, id);
    expect(seen).toMatchObject({ scheme: 'on', schemeProduct: { id: product, title: `${MARK} продукт-тайна` } });
    expect(seen.stages.map((s) => [s.name, s.tasks.map((x) => x.id)])).toEqual([['Полигон', [onStage]], ['Боевой', []]]);
    expect(seen.stages[0]!.targets).toMatchObject([{ repoId: r, branch: 'test', environment: 'stand-1', current: { sha: commit.slice(0, 10) } }]);

    for (const viewer of [mate, dev]) {
      const hidden = await read(viewer, id);
      expect(hidden).toMatchObject({ scheme: 'none', schemeProduct: null, stages: [] });
      // Сама выкладка — факт проекта, её видно и без схемы.
      expect(hidden.history!.items).toMatchObject([{ environment: 'stand-1', stageId: null }]);
      expect(JSON.stringify(hidden)).not.toMatch(/тайна|Полигон|Боевой/);
      await setParent(null);
      const alone = await read(viewer, id);
      await setParent(product);
      expect(hidden).toEqual(alone);
    }

    const spy = vi.spyOn(pool, 'query');
    const queries = async (): Promise<number> => { spy.mockClear(); await read(lead, id); return spy.mock.calls.length; };
    await queries();
    const small = await queries();
    for (let i = 0; i < 15; i += 1) {
      const sibling = await makeProject(`сосед ${i}`, lead.userId, 'private');
      await join(sibling, false, product);
      await makeRepo(sibling, `sibling-${i}`);
      await push(r, `feature/more-${i}`, [sha()], 5);
      await deploy(r, 'stand-1', sha(), pushed, 4, { ref: 'test' });
    }
    expect(await queries()).toBe(small);
    spy.mockRestore();

    // Своя схема отложена ради схемы продукта: кому он закрыт, тот видит свою выключенной.
    await makeScheme(id, [['Свой прод', 'prod', 'main', 'production']]);
    expect(await read(lead, id)).toMatchObject({ scheme: 'on', schemeProduct: null, stages: [{ name: 'Свой прод' }] });
    await bypassQuery('UPDATE project_deploy_schemes SET use_product=true WHERE project_id=$1', [id]);
    expect((await read(lead, id)).schemeProduct).toMatchObject({ id: product });
    expect(await read(mate, id)).toMatchObject({ scheme: 'off', schemeProduct: null, stages: [] });
  });
});

interface PlanNode { 'Node Type': string; 'Actual Total Time': number; 'Actual Loops': number; 'Actual Rows': number; Plans?: PlanNode[] }
interface Plan { Plan: PlanNode; 'Execution Time': number; 'Planning Time': number; JIT?: { Timing: { Total: number } } }

/** Куда ушло время запроса: выполнение, JIT и четыре самых дорогих узла без вложенных. */
async function planOf(sql: string, params: unknown[]): Promise<string> {
  const { rows } = await runWithAccount(acc, () => pool.query<{ 'QUERY PLAN': Plan[] }>(`EXPLAIN (ANALYZE, FORMAT JSON) ${sql}`, params));
  const plan = rows[0]!['QUERY PLAN'][0]!;
  const nodes: Array<{ ms: number; text: string }> = [];
  const full = (n: PlanNode): number => n['Actual Total Time'] * n['Actual Loops'];
  const walk = (n: PlanNode): void => {
    const ms = full(n) - (n.Plans ?? []).reduce((sum, x) => sum + full(x), 0);
    nodes.push({ ms, text: `${n['Node Type']} ${Math.round(ms)} мс (проходов ${n['Actual Loops']}, строк ${n['Actual Rows']})` });
    n.Plans?.forEach(walk);
  };
  walk(plan.Plan);
  const top = nodes.sort((a, b) => b.ms - a.ms).slice(0, 4).map((n) => n.text).join('; ');
  return `${Math.round(plan['Execution Time'])} мс, план ${Math.round(plan['Planning Time'])} мс, JIT ${Math.round(plan.JIT?.Timing.Total ?? 0)} мс; ${top}`;
}

describe('замер', () => {
  it('1000 веток, 1000 MR и 5000 событий: число запросов то же, что у маленького проекта', SLOW, async () => {
    const id = await makeProject('большой', lead.userId, 'private');
    const r = await makeRepo(id, 'big');
    await makeScheme(id, [['Тест', 'test', 'test', 'stand-1'], ['Прод', 'prod', 'main', 'production']]);
    const first = await task('первая задача', id);
    await push(r, 'feature/first', [sha()], 1);
    await link(first, r, 'branch', 'feature/first');
    const spy = vi.spyOn(pool, 'query');
    const queries = async (): Promise<number> => { spy.mockClear(); await read(lead, id); return spy.mock.calls.length; };
    await queries();
    const small = await queries();

    // Тело события — как у GitLab, с описанием на несколько килобайт: такие строки Postgres хранит отдельно от таблицы.
    const body = `(SELECT string_agg(md5(i::text || x), '') FROM generate_series(1, 120) x)`;
    await bypassQuery(
      `INSERT INTO git_events (account_id, repo_id, delivery_id, event_kind, event_name, payload, received_at, applied_at)
       SELECT $1, $2, $3::text || 'p' || i, 'push', 'push', jsonb_build_object('object_kind', 'push', 'ref', 'refs/heads/feature/b' || (i % 1000),
              'before', repeat('1', 40), 'after', encode(sha256(i::text::bytea), 'hex')::char(40), 'user_name', 'Разработчик', 'total_commits_count', 1,
              'commits', jsonb_build_array(jsonb_build_object('id', encode(sha256(i::text::bytea), 'hex')::char(40), 'title', 'правка', 'message', ${body}))),
              now() - (3000 - i) * interval '1 minute', now() FROM generate_series(1, 2000) i`, [acc, r, MARK]);
    await bypassQuery(
      `INSERT INTO git_events (account_id, repo_id, delivery_id, event_kind, event_name, payload, received_at, applied_at)
       SELECT $1, $2, $3::text || 'm' || i, 'merge_request', 'merge_request', jsonb_build_object('object_kind', 'merge_request', 'object_attributes',
              jsonb_build_object('iid', i % 1000 + 1, 'title', 'MR', 'state', 'opened', 'action', 'update', 'source_branch', 'feature/mr' || (i % 1000),
                'target_branch', 'test', 'description', ${body})),
              now() - (3000 - i) * interval '1 minute', now() FROM generate_series(1, 2000) i`, [acc, r, MARK]);
    await bypassQuery(
      `INSERT INTO git_events (account_id, repo_id, delivery_id, event_kind, event_name, payload, received_at, applied_at)
       SELECT $1, $2, $3::text || 'b' || i, 'build', 'build', jsonb_build_object('object_kind', 'build', 'build_id', i, 'pipeline_id', i, 'build_name', 'unit',
              'build_status', 'success'), now() - interval '1 hour', now() FROM generate_series(1, 1000) i`, [acc, r, MARK]);
    await bypassQuery(
      `INSERT INTO records (account_id, object_type_id, title, status_id, author_id, project_id)
       SELECT $1, $2, 'Объём ' || i, $3, $4, $5 FROM generate_series(1, 1000) i`, [acc, taskType, statuses.get('in_progress'), lead.userId, id]);
    await bypassQuery(
      `INSERT INTO git_links (account_id, record_id, repo_id, kind, ref, source)
       SELECT $1, id, $2, 'mr', row_number() OVER (ORDER BY id), 'webhook' FROM records WHERE account_id=$1 AND title LIKE 'Объём %'`, [acc, r]);
    await bypassQuery(
      `INSERT INTO record_links (from_id, to_id, kind)
       SELECT id, lead(id) OVER (ORDER BY id), 'blocks' FROM records WHERE account_id=$1 AND title LIKE 'Объём %' ORDER BY id LIMIT 999`, [acc]);
    for (const table of ['git_events', 'git_links', 'records', 'record_links']) await bypassQuery(`ANALYZE ${table}`);

    expect(await queries()).toBe(small);
    const tasksCall = spy.mock.calls.find(([sql]) => sql.includes('WITH task AS MATERIALIZED'))!;
    spy.mockRestore();
    const ms: number[] = [];
    let page = await read(lead, id);
    for (let i = 0; i < 7; i += 1) {
      const from = performance.now();
      page = await read(lead, id);
      ms.push(performance.now() - from);
    }
    ms.sort((a, b) => a - b);
    console.log(`[замер #394] 1000 веток, 1000 MR, 5000 событий: запросов ${small}, медиана ${Math.round(ms[3]!)} мс, худший из семи ${Math.round(ms[6]!)} мс, ответ ${Math.round(Buffer.byteLength(JSON.stringify(page)) / 1024)} КБ`);
    console.log(`[замер #394] задачи и блокеры: ${await planOf(tasksCall[0], tasksCall[1]!)}`);
    // Каждую задачу объёма, кроме первой, держит предыдущая.
    expect(page.tasks.filter((x) => x.blockers === 1).length).toBeGreaterThan(190);
    expect([page.branches.total, page.mrs.total]).toEqual([1001, 1000]);
    expect([page.branches.items.length, page.mrs.items.length]).toEqual([200, 200]);
    expect(ms[0]).toBeLessThan(3000);
  });
});
