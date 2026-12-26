// Схема выкладки от продукта (GitLab #386) на живой базе: чья схема действует, что видят те,
// кому продукт закрыт, и что происходит со статусами, когда схему берут и перестают брать.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { bypassConnect, pool, runWithAccount } from '../db.js';
import { handlePush } from '../integrations/gitlab.js';
import { handleDeployment } from '../integrations/gitlab-deploy.js';
import { handleMergeRequest } from '../integrations/gitlab-mr.js';
import { recordDelivery } from '../git/events.js';
import { ensureRepo, type GitRepo } from '../git/repos.js';
import { recordGitPanel } from '../git/panel.js';
import { gitCardSummaries } from '../git/card-summary.js';
import { setStatus, type Viewer } from '../records.js';
import {
  deploySchemeFor, deploySchemeSettings, deploySchemesSeenBy, saveDeployScheme, schemeImpact, takeProductScheme,
} from '../dev/deploy-scheme.js';
import { readMyWork } from '../dev/my-work.js';

const MARK = `inherit${Date.now()}`;
const SLOW = 90_000;
const run = <T>(fn: () => Promise<T>): Promise<T> => runWithAccount(1, fn);
const records: number[] = [];
const repos: number[] = [];
const users: number[] = [];
let n = 0;
const sha = (): string => (++n).toString(16).padStart(4, '0').repeat(10);

const POLYGON = { name: 'Полигон', kind: 'test', targets: [{ branch: 'test', environment: 'stand-1' }] };
const LIVE = { name: 'Боевой', kind: 'prod', targets: [{ branch: 'main', environment: 'production' }] };
const SECRET = /Полигон|Боевой|Закрытый продукт/;
/** Ответ о проекте, у которого нет ни своей схемы, ни продукта. */
const NOTHING = { source: 'none', scheme: null, product: null, own: null, parentProduct: null, mismatch: null, heirs: [] };

/** Видит всё. */
let owner: Viewer;
/** Видит продукт, но не проекты в нём. */
let productAdmin: Viewer;
/** Видит и вправе менять проект, но не продукт. */
let partMember: Viewer;
/** Внешний участник. */
let guest: Viewer;
let product: { id: number; repo: GitRepo };

async function user(name: string, role: 'admin' | 'member', kind: 'staff' | 'client'): Promise<Viewer> {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO users (account_id, login, name, role, status, kind) VALUES (1, $1, $2, $3, 'active', $4) RETURNING id`,
    [`${MARK}-${++n}`, name, role, kind]);
  users.push(Number(rows[0]!.id));
  return { userId: Number(rows[0]!.id), role, isStaff: kind === 'staff' };
}
async function record(type: 'task' | 'project', title: string, projectId: number | null = null): Promise<number> {
  const id = Number((await pool.query<{ id: string }>(
    `INSERT INTO records (account_id, object_type_id, title, project_id, status_id, author_id, data)
     SELECT 1, ot.id, $1::text, $3::bigint, (SELECT s.id FROM statuses s WHERE s.status_set_id = ot.status_set_id AND s.key = 'new'), $4::bigint, '{"_dev": true}'::jsonb
       FROM object_types ot WHERE ot.account_id = 1 AND ot.key = $2 RETURNING id`, [`${title} ${MARK}`, type, projectId, owner.userId])).rows[0]!.id);
  records.push(id);
  return id;
}
async function addRepo(projectId: number): Promise<GitRepo> {
  const repo = await ensureRepo({ provider: 'gitlab', baseUrl: 'https://git.test.local', projectPath: `${MARK}/app${++n}` }, 'webhook');
  repos.push(repo.id);
  await pool.query(`UPDATE git_repos SET default_branch = 'main' WHERE id = $1`, [repo.id]);
  await pool.query('INSERT INTO project_repos (project_id, repo_id, account_id) VALUES ($1, $2, 1)', [projectId, repo.id]);
  return { ...repo, defaultBranch: 'main' };
}
/** Проект с репозиторием, закрытый для всех, кроме владельца и названных. */
async function project(title: string, opts: { parent?: number | null; root?: boolean; members?: Viewer[] } = {}): Promise<{ id: number; repo: GitRepo }> {
  const id = await record('project', title);
  await pool.query(`INSERT INTO project_access (project_id, account_id, owner_id, mode) VALUES ($1, 1, $2, 'selected')`, [id, owner.userId]);
  for (const v of opts.members ?? []) {
    await pool.query('INSERT INTO project_access_users (project_id, user_id, account_id) VALUES ($1, $2, 1)', [id, v.userId]);
  }
  await pool.query(
    `INSERT INTO project_code (project_id, account_id, code_mode, is_product_root, parent_project_id) VALUES ($1, 1, 'gitlab', $2, $3)`,
    [id, opts.root === true, opts.parent ?? null]);
  return { id, repo: await addRepo(id) };
}
const part = (title = 'Пилот') => project(title, { parent: product.id, members: [partMember] });
async function task(projectId: number): Promise<number> {
  const id = await record('task', 'Задача', projectId);
  for (const v of [partMember, guest]) {
    await pool.query(`INSERT INTO record_assignees (record_id, user_id, role) VALUES ($1, $2, 'assignee')`, [id, v.userId]);
  }
  return id;
}
const saveProductScheme = (over: Record<string, unknown> = {}) =>
  saveDeployScheme(product.id, { enabled: true, reviewOn: 'merged', stages: [POLYGON, LIVE], ...over }, owner.userId);

const statusOf = async (id: number): Promise<string> => (await pool.query<{ key: string }>(
  'SELECT s.key FROM records r JOIN statuses s ON s.id = r.status_id WHERE r.id = $1', [id])).rows[0]!.key;
const feed = async (id: number): Promise<string> => (await pool.query<{ t: string }>(
  `SELECT COALESCE(string_agg(concat(text, payload::text), ' | ' ORDER BY id), '') AS t FROM record_actions WHERE record_id = $1`, [id])).rows[0]!.t;

async function journal(repo: GitRepo, eventName: string, payload: Record<string, unknown>) {
  const { id } = await recordDelivery({ deliveryId: `${MARK}-${++n}`, eventName, payload, repoId: repo.id });
  return { repo, eventId: id };
}
async function push(repo: GitRepo, branch: string, after: string): Promise<void> {
  const payload = {
    object_kind: 'push', ref: `refs/heads/${branch}`, after, user_username: 'nobody-in-erp', project: { name: 'app' },
    commits: [{ id: after, message: 'Merge branch' }],
  };
  await handlePush(payload as never, await journal(repo, 'Push Hook', payload));
}
async function mr(repo: GitRepo, id: number, target: string, iid: number, state: 'opened' | 'merged'): Promise<string> {
  const merged = state === 'merged' ? sha() : null;
  if (merged) await push(repo, target, merged);
  const payload = {
    object_kind: 'merge_request' as const, user: { username: 'nobody-in-erp' }, project: { name: 'app' },
    object_attributes: { iid, title: `Правка, закрывает AVA-${id}`, state, source_branch: 'x', target_branch: target, merge_commit_sha: merged },
  };
  await handleMergeRequest(payload, await journal(repo, 'Merge Request Hook', payload));
  return merged ?? '';
}
async function deploy(repo: GitRepo, environment: string, ref: string, commit: string): Promise<void> {
  const payload = {
    object_kind: 'deployment' as const, status: 'success', deployment_id: ++n, environment,
    status_changed_at: '2026-12-13T05:00:00Z', sha: commit, ref, project: { name: 'app' },
  };
  await handleDeployment(payload, await journal(repo, 'Deployment Hook', payload));
}
/** Каким правилом живёт проект сейчас: открыт MR новой задачи — по схеме «В работе», без неё «На проверке». */
async function ruleOf(p: { id: number; repo: GitRepo }): Promise<'схема' | 'общее'> {
  const id = await task(p.id);
  await mr(p.repo, id, 'test', ++n, 'opened');
  return await statusOf(id) === 'in_progress' ? 'схема' : 'общее';
}

beforeAll(() => run(async () => {
  const boss = (await pool.query<{ id: string }>(
    `SELECT id FROM users WHERE account_id = 1 AND role = 'owner' AND status = 'active' ORDER BY id LIMIT 1`)).rows[0]!;
  owner = { userId: Number(boss.id), role: 'owner', isStaff: true };
  productAdmin = await user('Ведущий продукта', 'admin', 'staff');
  partMember = await user('Участник проекта', 'member', 'staff');
  guest = await user('Заказчик', 'member', 'client');
  product = await project('Закрытый продукт', { root: true, members: [productAdmin] });
  await saveProductScheme();
}), SLOW);

afterAll(() => run(async () => {
  for (const t of ['git_record_deliveries', 'git_deployments', 'git_links']) await pool.query(`DELETE FROM ${t} WHERE repo_id = ANY($1::bigint[])`, [repos]);
  await pool.query('DELETE FROM git_events WHERE delivery_id LIKE $1', [`${MARK}%`]);
  await pool.query('DELETE FROM record_assignees WHERE record_id = ANY($1::bigint[])', [records]);
  await pool.query('DELETE FROM record_actions WHERE record_id = ANY($1::bigint[])', [records]);
  await pool.query('UPDATE project_code SET parent_project_id = NULL WHERE project_id = ANY($1::bigint[])', [records]);
  await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[]) AND project_id IS NOT NULL', [records]);
  await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [records]);
  await pool.query('DELETE FROM git_repos WHERE id = ANY($1::bigint[])', [repos]);
  // Журнал событий ссылается на автора без каскада.
  await pool.query('DELETE FROM outbox WHERE event_id IN (SELECT id FROM domain_events WHERE actor_id = ANY($1::bigint[]))', [users]);
  await pool.query('DELETE FROM domain_events WHERE actor_id = ANY($1::bigint[])', [users]);
  await pool.query('DELETE FROM users WHERE id = ANY($1::bigint[])', [users]);
}), SLOW);

describe('проект без своей схемы', () => {
  it('статус идёт по схеме продукта; этапы видит только тот, кто видит продукт; лента о них молчит', () => run(async () => {
    const p = await part();
    const id = await task(p.id);
    await mr(p.repo, id, 'test', 1, 'opened');
    expect(await statusOf(id)).toBe('in_progress');
    const merged = await mr(p.repo, id, 'test', 1, 'merged');
    expect(await statusOf(id)).toBe('review');
    await deploy(p.repo, 'stand-1', 'test', merged);

    const full = await recordGitPanel(id, owner);
    expect(full.deployScheme?.stages.map((s) => s.name)).toEqual(['Полигон', 'Боевой']);
    expect(full.deployScheme).not.toHaveProperty('productId');
    expect(full.deploySchemeProduct).toMatchObject({ id: product.id });
    expect(full.release).toMatchObject({ live: false, reached: 'Полигон' });
    expect((await gitCardSummaries([id], owner)).get(id)?.unreleased).toBe(true);

    for (const viewer of [partMember, guest, undefined]) {
      const panel = await recordGitPanel(id, viewer);
      expect(panel).toMatchObject({ deployScheme: null, deploySchemeProduct: null, release: null });
      // Сами выкладки — факты проекта, они видны.
      expect(panel.deliveries).toMatchObject([{ environment: 'stand-1', stageId: null }]);
      expect(JSON.stringify(panel)).not.toMatch(SECRET);
      expect((await gitCardSummaries([id], viewer)).get(id)).not.toHaveProperty('unreleased');
    }
    expect(JSON.stringify(await readMyWork(partMember))).not.toMatch(SECRET);

    // Закрыли до прода, затем выложили на прод: ни предупреждения, ни «последнего этапа» в общей ленте.
    await setStatus(id, 'done', owner.userId, { role: 'owner' });
    await push(p.repo, 'main', merged);
    await deploy(p.repo, 'production', 'main', merged);
    const text = await feed(id);
    expect(text).toContain('Выложено на');
    expect(text).not.toMatch(SECRET);
    expect(text).not.toMatch(/последний этап|код ещё не|closed_before_release/);
    expect((await recordGitPanel(id, owner)).release?.live).toBe(true);
  }), SLOW);

  it('настройки: без доступа к продукту ответ тот же, что у проекта без продукта', () => run(async () => {
    const p = await part();
    const alone = await project('Отдельный', { members: [partMember] });
    expect(await deploySchemeSettings(p.id, partMember)).toEqual(NOTHING);
    expect(await deploySchemeSettings(alone.id, partMember)).toEqual(NOTHING);
    expect(await deploySchemeFor(p.id, partMember)).toEqual({ source: 'none', scheme: null, product: null });

    const seen = await deploySchemeSettings(p.id, owner);
    expect(seen).toMatchObject({ source: 'product', product: { id: product.id }, parentProduct: { id: product.id }, own: null, mismatch: null });
    expect(seen.scheme?.stages.map((s) => s.name)).toEqual(['Полигон', 'Боевой']);
  }), SLOW);

  it('кому продукт закрыт, заводит свою с нуля и чужих этапов не получает', () => run(async () => {
    const p = await part();
    const alone = await project('Без продукта', { members: [partMember] });
    const refusal = (id: number) => takeProductScheme(id, partMember).then(() => null, (e: Error & { status: number }) => [e.status, e.message]);
    expect(await refusal(p.id)).toEqual(await refusal(alone.id));
    expect((await refusal(p.id))?.[0]).toBe(400);

    // Угадал номера этапов продукта — отказ тот же, что у несуществующих, без названий.
    const stages = (await deploySchemeFor(product.id, owner)).scheme!.stages;
    const guess = (id: number) => saveDeployScheme(p.id, {
      enabled: true, stages: [{ id, name: 'Мой', kind: 'test', targets: [{ branch: 'a', environment: 'b' }] }],
    }, partMember.userId).then(() => null, (e: Error & { status: number }) => [e.status, e.message]);
    expect(await guess(stages[0]!.id)).toEqual(await guess(999_999_999));
    expect((await guess(stages[0]!.id))?.[0]).toBe(409);
    expect(await deploySchemeSettings(p.id, partMember)).toEqual(NOTHING);

    await saveDeployScheme(p.id, { enabled: true, reviewOn: 'opened', stages: [{ ...LIVE, name: 'Мой прод' }] }, partMember.userId);
    const mine = await deploySchemeSettings(p.id, partMember);
    expect(mine).toMatchObject({ source: 'own', parentProduct: null, mismatch: null });
    expect(mine.own?.stages.map((s) => s.name)).toEqual(['Мой прод']);
    expect(await ruleOf(p)).toBe('общее'); // «MR открыт» — правило своей схемы, а не продукта
    expect((await deploySchemeFor(product.id, owner)).scheme!.stages).toEqual(stages);
  }), SLOW);

  it('не наследует, пока в схеме описаны не все репозитории; без репозиториев — тоже', () => run(async () => {
    const p = await part();
    expect(await ruleOf(p)).toBe('схема');
    const extra = await addRepo(p.id);
    const only = (t: typeof POLYGON) => ({ ...t, targets: t.targets.map((x) => ({ ...x, repoId: product.repo.id })) });
    try {
      // Прод описан для всех, тест — только для репозитория самого продукта.
      await saveProductScheme({ stages: [only(POLYGON), LIVE] });
      expect(await ruleOf(p)).toBe('общее');
      const view = await deploySchemeSettings(p.id, owner);
      expect(view).toMatchObject({ source: 'none', scheme: null, mismatch: { reason: 'uncovered' } });
      expect((view.mismatch as { repoIds: number[] }).repoIds.sort()).toEqual([p.repo.id, extra.id].sort());
      expect(await deploySchemeSettings(p.id, partMember)).toEqual(NOTHING);
      await expect(takeProductScheme(p.id, owner)).rejects.toMatchObject({ status: 409 });
    } finally {
      await saveProductScheme();
    }
    expect(await ruleOf(p)).toBe('схема');
    await pool.query('DELETE FROM project_repos WHERE project_id = $1', [p.id]);
    expect(await deploySchemeSettings(p.id, owner)).toMatchObject({ source: 'none', mismatch: { reason: 'no_repos' } });
  }), SLOW);

  it('схему промежуточного проекта вложенный не берёт — только схему продукта', () => run(async () => {
    const middle = await part('Средний');
    await saveDeployScheme(middle.id, { enabled: true, reviewOn: 'opened', stages: [{ ...LIVE, name: 'Средний прод' }] }, owner.userId);
    const deep = await project('Глубокий', { parent: middle.id, members: [partMember] });
    expect((await deploySchemeFor(deep.id, owner)).scheme?.stages.map((s) => s.name)).toEqual(['Полигон', 'Боевой']);
    expect(await ruleOf(deep)).toBe('схема');
  }), SLOW);
});

describe('своя схема и схема продукта', () => {
  it('своя главнее; «Брать у продукта» откладывает её, не удаляя; вернуть можно целиком', () => run(async () => {
    const p = await part();
    const own = (await saveDeployScheme(p.id, { enabled: true, reviewOn: 'opened', stages: [{ ...LIVE, name: 'Свой прод' }] }, owner.userId))!;
    expect(await ruleOf(p)).toBe('общее');
    expect(await deploySchemeSettings(p.id, owner)).toMatchObject({ source: 'own', parentProduct: { id: product.id }, mismatch: null });

    await takeProductScheme(p.id, owner);
    expect(await ruleOf(p)).toBe('схема');
    const taken = await deploySchemeSettings(p.id, owner);
    expect(taken).toMatchObject({ source: 'product', own: { enabled: false } });
    expect(taken.own?.stages).toEqual(own.stages);
    // Без доступа к продукту своя выглядит просто выключенной, и правка её этапов наследование не отменяет.
    const hidden = { ...NOTHING, source: 'own', scheme: { ...own, enabled: false }, own: { ...own, enabled: false } };
    expect(await deploySchemeSettings(p.id, partMember)).toEqual(hidden);
    await saveDeployScheme(p.id, { ...own, enabled: false }, partMember.userId);
    expect(await ruleOf(p)).toBe('схема');

    await saveDeployScheme(p.id, own, owner.userId);
    const back = await deploySchemeSettings(p.id, owner);
    expect(back).toMatchObject({ source: 'own', own: { enabled: true } });
    expect(back.own?.stages.map((s) => s.id)).toEqual(own.stages.map((s) => s.id));
    expect(await ruleOf(p)).toBe('общее');
  }), SLOW);

  it('своя выключена намеренно — проект живёт по общим правилам, схему продукта не берёт', () => run(async () => {
    const p = await part();
    await saveDeployScheme(p.id, { enabled: false, useProduct: false, stages: [LIVE] }, owner.userId);
    expect(await ruleOf(p)).toBe('общее');
    await takeProductScheme(p.id, owner);
    expect(await ruleOf(p)).toBe('схема');
    await saveDeployScheme(p.id, { enabled: false, useProduct: false, stages: [LIVE] }, owner.userId);
    expect(await ruleOf(p)).toBe('общее');
  }), SLOW);
});

describe('схему берут и перестают брать', () => {
  const setParent = (id: number, parent: number | null) => pool.query('UPDATE project_code SET parent_project_id = $2 WHERE project_id = $1', [id, parent]);
  const setRoot = (on: boolean) => pool.query('UPDATE project_code SET is_product_root = $2 WHERE project_id = $1', [product.id, on]);

  it.each([
    ['схему продукта выключили', () => saveProductScheme({ enabled: false }), () => saveProductScheme()],
    ['отметку «Сам продукт» сняли', () => setRoot(false), () => setRoot(true)],
    ['убрали «Входит в»', (id: number) => setParent(id, null), (id: number) => setParent(id, product.id)],
  ] as const)('%s: статусы и лента не тронуты, со следующего события общие правила; вернули — снова схема', (_name, off, on) => run(async () => {
    const p = await part();
    const working = await task(p.id);
    await mr(p.repo, working, 'test', 1, 'opened');
    const review = await task(p.id);
    await mr(p.repo, review, 'test', 2, 'merged');
    const state = async () => [await statusOf(working), await statusOf(review), await feed(working), await feed(review)];
    const before = await state();
    expect(before.slice(0, 2)).toEqual(['in_progress', 'review']);
    try {
      await off(p.id);
      expect(await state()).toEqual(before);
      expect((await recordGitPanel(working, owner)).deployScheme).toBeNull();
      expect(await ruleOf(p)).toBe('общее');
    } finally {
      await on(p.id);
    }
    expect(await state()).toEqual(before);
    expect((await recordGitPanel(working, owner)).deployScheme?.stages).toHaveLength(2);
    expect(await ruleOf(p)).toBe('схема');
    expect(await state()).toEqual(before);
  }), SLOW);

  it('уже выложенная задача сразу показывает этап, но не получает ни статуса, ни строки в ленте', () => run(async () => {
    const p = await project('Вошёл позже', { members: [partMember] });
    const id = await task(p.id);
    const merged = await mr(p.repo, id, 'main', 1, 'merged');
    await deploy(p.repo, 'production', 'main', merged);
    // Выкладка прошла раньше, чем ERP узнала о слиянии: вебхук запоздал. Состава у неё нет — схемы ещё не было.
    expect((await pool.query(
      `SELECT d.link_ids, bool_and(l.created_at > d.deployed_at) AS late FROM git_record_deliveries d
         JOIN git_links l ON l.record_id = d.record_id WHERE d.record_id = $1 GROUP BY d.link_ids`, [id])).rows).toEqual([{ link_ids: null, late: true }]);
    const before = [await statusOf(id), await feed(id)];
    await setParent(p.id, product.id);
    const panel = await recordGitPanel(id, owner);
    const live = panel.deployScheme!.stages[1]!;
    expect(panel.deliveries).toMatchObject([{ environment: 'production', stageId: live.id }]);
    expect(panel.release).toMatchObject({ live: true, ready: true });
    expect([await statusOf(id), await feed(id)]).toEqual(before);
  }), SLOW);

  it('доработку выложили, пока схемы не было: после возврата схемы на проде весь код, а не прежний состав', () => run(async () => {
    const p = await part('Уходил и вернулся');
    const id = await task(p.id);
    await deploy(p.repo, 'production', 'main', await mr(p.repo, id, 'main', 1, 'merged'));
    expect((await recordGitPanel(id, owner)).release?.live).toBe(true);
    await setParent(p.id, null);
    const second = await mr(p.repo, id, 'main', 2, 'merged');
    await setParent(p.id, product.id);
    expect((await recordGitPanel(id, owner)).release?.live).toBe(false);
    await setParent(p.id, null);
    await deploy(p.repo, 'production', 'main', second);
    await setParent(p.id, product.id);
    expect((await recordGitPanel(id, owner)).release?.live).toBe(true);
  }), SLOW);
});

describe('предупреждение до сохранения', () => {
  it('считается правами смотрящего; перенос называет и прежний, и новый продукт', () => run(async () => {
    const p = await part('Видимый владельцу');
    const titles = async (v: Viewer) => (await schemeImpact(product.id, v)).projects.map((x) => x.id);
    expect(await titles(owner)).toContain(p.id);
    expect(await titles(productAdmin)).not.toContain(p.id);
    expect((await deploySchemeSettings(product.id, productAdmin)).heirs.map((x) => x.id)).not.toContain(p.id);

    expect(await schemeImpact(p.id, owner, null)).toMatchObject({ product: null, leaving: { id: product.id }, projects: [{ id: p.id }] });
    expect(await schemeImpact(p.id, partMember, null)).toMatchObject({ product: null, leaving: null });
    const alone = await project('Войдёт', { members: [partMember] });
    expect(await schemeImpact(alone.id, owner, p.id)).toMatchObject({ product: { id: product.id }, leaving: null, projects: [{ id: alone.id }] });
    // Родитель виден, а его продукт — нет: ответ о продукте молчит.
    expect(await schemeImpact(alone.id, partMember, p.id)).toMatchObject({ product: null, leaving: null });
    // Со своей схемой переезд ничего не меняет.
    await saveDeployScheme(alone.id, { enabled: true, stages: [LIVE] }, owner.userId);
    expect((await schemeImpact(alone.id, owner, p.id)).projects).toEqual([]);
  }), SLOW);
});

describe('нагрузка и миграция', () => {
  it('число запросов не зависит от числа проектов и задач', () => run(async () => {
    const ids: number[] = [];
    for (let i = 0; i < 4; i += 1) {
      const p = await part(`Нагрузка ${i}`);
      ids.push(await task(p.id), await task(p.id));
    }
    const count = async (list: number[]): Promise<number> => {
      const spy = vi.spyOn(pool, 'query');
      try {
        expect((await deploySchemesSeenBy(list, owner)).size).toBe(list.length);
        return spy.mock.calls.length;
      } finally {
        spy.mockRestore();
      }
    };
    expect(await count(ids)).toBe(await count(ids.slice(0, 1)));
  }), SLOW);

  const migration0335Path = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../packages/db/migrations/0335_deploy_scheme_from_product.sql');
  it.runIf(existsSync(migration0335Path))('0335 применяется дважды, откатывается командой из своего комментария; схемы целы и не отложены', async () => {
    const sql = readFileSync(migration0335Path, 'utf8');
    const rollback = sql.split('\n').filter((line) => /^--\s+ALTER TABLE/.test(line)).map((line) => line.replace(/^--\s+/, '')).join('\n');
    const schema = `m0335_${Date.now()}`;
    const client = await bypassConnect();
    try {
      await client.query(`CREATE SCHEMA ${schema}`);
      await client.query(`SET search_path TO ${schema}`);
      await client.query('CREATE TABLE project_deploy_schemes (project_id bigint PRIMARY KEY, enabled boolean); INSERT INTO project_deploy_schemes VALUES (1, true), (2, false)');
      const before = (await client.query('SELECT * FROM project_deploy_schemes ORDER BY 1')).rows;
      await client.query(sql);
      await client.query(sql);
      expect((await client.query('SELECT use_product FROM project_deploy_schemes')).rows).toEqual([{ use_product: false }, { use_product: false }]);
      expect(rollback).not.toBe('');
      await client.query(rollback);
      expect((await client.query('SELECT * FROM project_deploy_schemes ORDER BY 1')).rows).toEqual(before);
      await client.query(sql);
    } finally {
      await client.query('RESET search_path').catch(() => undefined);
      await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => undefined);
      client.release();
    }
  }, SLOW);
});
