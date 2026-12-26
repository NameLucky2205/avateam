// Статус задачи от фактов кода и основание для «Готово» на живой базе (GitLab #384).
// События идут через журнал и общий разбор, как настоящие. Правила без базы —
// dev/release-state.test.ts и dev/deploy-scheme-rules.test.ts; сама схема — deploy-scheme.test.ts.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { setStatus } from '../records.js';
import { handleGitEvent } from '../git/dispatch.js';
import { processEvent, recordDelivery } from '../git/events.js';
import { ensureRepo, type GitRepo } from '../git/repos.js';
import { recordGitPanel } from '../git/panel.js';
import { gitCardSummaries } from '../git/card-summary.js';
import { saveDeployScheme } from '../dev/deploy-scheme.js';

const MARK = `statuscode${Date.now()}`;
const SLOW = { timeout: 60000 };
const records: number[] = [];
const repos: number[] = [];
const boards: number[] = [];
let n = 0;
const sha = (): string => (++n).toString(16).padStart(4, '0').repeat(10);
const ZERO = '0'.repeat(40);

async function record(type: 'task' | 'project', projectId: number | null = null): Promise<number> {
  const id = Number((await pool.query(
    `INSERT INTO records (account_id, object_type_id, title, project_id, status_id)
     SELECT $1, ot.id, $2, $4, (SELECT s.id FROM statuses s WHERE s.status_set_id = ot.status_set_id AND s.key = 'new')
       FROM object_types ot WHERE ot.account_id = $1 AND ot.key = $3 RETURNING id`,
    [await accountId(), `${MARK} ${type} ${++n}`, type, projectId])).rows[0].id);
  records.push(id);
  return id;
}

interface Project { id: number; repo: GitRepo }
async function project(): Promise<Project> {
  const id = await record('project');
  const repo = await ensureRepo({ provider: 'gitlab', baseUrl: 'https://git.test.local', projectPath: `${MARK}/app${++n}` }, 'webhook');
  repos.push(repo.id);
  await pool.query(`UPDATE git_repos SET default_branch = 'main' WHERE id = $1`, [repo.id]);
  await pool.query('INSERT INTO project_repos (project_id, repo_id, account_id) VALUES ($1, $2, $3)', [id, repo.id, await accountId()]);
  return { id, repo: { ...repo, defaultBranch: 'main' } };
}

const DEV = { name: 'Тест', kind: 'test', targets: [{ branch: 'dev', environment: 'development/front' }] };
const PROD = { name: 'Прод', kind: 'prod', targets: [{ branch: 'main', environment: 'production' }] };
async function projectWith(stages: unknown[], reviewOn = 'merged'): Promise<Project> {
  const p = await project();
  await saveDeployScheme(p.id, { enabled: true, reviewOn, stages }, null);
  return p;
}

const statusOf = async (id: number): Promise<string> => (await pool.query(
  'SELECT s.key FROM records r JOIN statuses s ON s.id = r.status_id WHERE r.id = $1', [id])).rows[0].key;
const feed = async (id: number): Promise<string> => (await pool.query(
  `SELECT COALESCE(string_agg(text, ' | ' ORDER BY id), '') AS t FROM record_actions WHERE record_id = $1`, [id])).rows[0].t;
const release = async (id: number) => (await recordGitPanel(id)).release;
/** Человек меняет статус руками. */
const byHand = (id: number, key: string) => setStatus(id, key, null);

/** Событие целиком: журнал → разбор. Упало при разборе — тест должен это увидеть. */
async function send(p: Project, eventName: string, payload: Record<string, unknown>): Promise<void> {
  const { id } = await recordDelivery({ deliveryId: `${MARK}-${++n}`, eventName, payload: { project: { name: 'app' }, ...payload }, repoId: p.repo.id });
  const result = await processEvent(id!, handleGitEvent);
  const error = (await pool.query('SELECT error FROM git_events WHERE id = $1', [id])).rows[0].error;
  expect({ result, error }).toEqual({ result: 'applied', error: null });
}
interface Commit { id: string; message: string }
const commit = (message: string): Commit => ({ id: sha(), message });
/** GitLab кладёт в push не больше 20 последних коммитов. */
const push = (p: Project, branch: string, commits: Commit[], before?: string) => send(p, 'Push Hook', {
  object_kind: 'push', ref: `refs/heads/${branch}`, before, after: commits.at(-1)!.id, user_username: 'nobody-in-erp', commits: commits.slice(-20),
});
interface Mr { iid: number; title: string; source: string; target: string; head?: string }
const mr = (p: Project, m: Mr, state: string, mergeSha: string | null = null, updatedAt?: string) => send(p, 'Merge Request Hook', {
  object_kind: 'merge_request', user: { username: 'nobody-in-erp' },
  object_attributes: {
    iid: m.iid, title: m.title, state, source_branch: m.source, target_branch: m.target, merge_commit_sha: mergeSha,
    ...(m.head ? { last_commit: { id: m.head } } : {}), ...(updatedAt ? { updated_at: updatedAt } : {}),
  },
});
/** Влить MR: push коммита слияния с содержимым ветки и само событие MR. */
async function merge(p: Project, m: Mr, commits: Commit[] = []): Promise<string> {
  const merged = commit(`Merge branch '${m.source}' into '${m.target}'\n\n${m.title}`);
  await push(p, m.target, [...commits, merged]);
  await mr(p, m, 'merged', merged.id);
  return merged.id;
}
const deploy = (p: Project, environment: string, ref: string, commitSha: string, over: Record<string, unknown> = {}) => send(p, 'Deployment Hook', {
  object_kind: 'deployment', status: 'success', deployment_id: ++n, environment,
  status_changed_at: new Date(Date.UTC(2026, 11, 13, 5, 0, n)).toISOString(), sha: commitSha, ref, ...over,
});

afterAll(async () => {
  await pool.query('DELETE FROM boards WHERE id = ANY($1::bigint[])', [boards]);
  for (const t of ['git_record_deliveries', 'git_deployments', 'git_links']) await pool.query(`DELETE FROM ${t} WHERE repo_id = ANY($1::bigint[])`, [repos]);
  await pool.query('DELETE FROM git_events WHERE delivery_id LIKE $1', [`${MARK}%`]);
  await pool.query('DELETE FROM record_actions WHERE record_id = ANY($1::bigint[])', [records]);
  await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [[...records].reverse()]);
  await pool.query('DELETE FROM git_repos WHERE id = ANY($1::bigint[])', [repos]);
  await pool.end();
}, 60000);

describe('путь задачи', () => {
  it('сразу в прод: коммит → MR → влит → прод → основание; «Готово» ставит человек', SLOW, async () => {
    const p = await projectWith([PROD]);
    const task = await record('task', p.id);
    const work = commit(`AVA-${task} первая правка`);
    await push(p, `feature/AVA-${task}-x`, [work], ZERO);
    expect(await statusOf(task)).toBe('in_progress');
    const m: Mr = { iid: 1, title: 'Правка', source: `feature/AVA-${task}-x`, target: 'main', head: work.id };
    await mr(p, m, 'opened');
    expect(await statusOf(task)).toBe('in_progress');
    const merged = await merge(p, m, [work]);
    expect(await statusOf(task)).toBe('review');
    expect(await release(task)).toMatchObject({ live: false, ready: false, reached: null });
    expect((await gitCardSummaries([task])).get(task)?.unreleased).toBe(true);

    await deploy(p, 'production', 'main', merged);
    expect(await statusOf(task)).toBe('review');
    expect(await release(task)).toMatchObject({ stage: 'Прод', kind: 'prod', live: true, ready: true });
    expect((await release(task))!.since).toMatch(/^2026-12-13T05:/);
    expect((await gitCardSummaries([task])).get(task)?.unreleased).toBeUndefined();
    expect(await feed(task)).toContain('задачу можно закрыть');

    await byHand(task, 'done');
    expect(await feed(task)).not.toContain('код ещё не на проде');
  });

  it('тест → прод: этап отмечен, основание — только после прода; доработка снимает его до новой выкладки', SLOW, async () => {
    const p = await projectWith([DEV, PROD], 'opened');
    const task = await record('task', p.id);
    const m: Mr = { iid: 1, title: `Правка, закрывает AVA-${task}`, source: 'x', target: 'dev' };
    await mr(p, m, 'opened');
    expect(await statusOf(task)).toBe('review'); // правило проекта «MR открыт»
    const onDev = await merge(p, m);
    await deploy(p, 'development/front', 'dev', onDev);
    expect(await release(task)).toMatchObject({ live: false, ready: false, reached: 'Тест' });
    const first = await merge(p, { iid: 2, title: 'DEV to Main', source: 'dev', target: 'main', head: onDev });
    await deploy(p, 'production', 'main', first);
    expect(await release(task)).toMatchObject({ ready: true });

    const second = await merge(p, { iid: 3, title: `Ещё правка, закрывает AVA-${task}`, source: 'y', target: 'dev' });
    expect(await release(task)).toMatchObject({ live: false, ready: false });
    await deploy(p, 'development/front', 'dev', second);
    const again = await merge(p, { iid: 4, title: 'DEV to Main', source: 'dev', target: 'main', head: second });
    await deploy(p, 'production', 'main', again);
    expect(await release(task)).toMatchObject({ ready: true });

    // Прод вернули на прошлую версию: доработки там больше нет.
    await deploy(p, 'production', 'main', first);
    expect(await release(task)).toMatchObject({ live: false });
  });
});

describe('повтор и неверный порядок событий', () => {
  it('вернули на доработку: прежний код задачу больше не двигает, новая работа — двигает', SLOW, async () => {
    const p = await projectWith([DEV, PROD], 'deployed');
    const task = await record('task', p.id);
    const m: Mr = { iid: 1, title: `Правка, закрывает AVA-${task}`, source: 'x', target: 'dev' };
    const onDev = await merge(p, m);
    const id = ++n;
    await deploy(p, 'development/front', 'dev', onDev, { deployment_id: id });
    expect(await statusOf(task)).toBe('review');

    await byHand(task, 'in_progress');
    await deploy(p, 'development/front', 'dev', onDev, { deployment_id: id }); // повтор той же выкладки
    await deploy(p, 'development/front', 'dev', onDev); // перезапуск задания
    await mr(p, m, 'merged', onDev); // повтор MR
    const rel = await merge(p, { iid: 2, title: `DEV to Main, закрывает AVA-${task}`, source: 'dev', target: 'main', head: onDev });
    await deploy(p, 'production', 'main', rel); // выпуск с недоделанной задачей
    expect(await statusOf(task)).toBe('in_progress');

    const fix = await merge(p, { iid: 3, title: `Доработка, закрывает AVA-${task}`, source: 'y', target: 'dev' });
    await deploy(p, 'development/front', 'dev', fix);
    expect(await statusOf(task)).toBe('review');
  });

  it('закрытую и отменённую задачу события не открывают', SLOW, async () => {
    const p = await projectWith([PROD]);
    for (const key of ['done', 'cancelled']) {
      const task = await record('task', p.id);
      await byHand(task, key);
      const merged = await merge(p, { iid: ++n, title: `Правка, закрывает AVA-${task}`, source: 'x', target: 'main' });
      await deploy(p, 'production', 'main', merged);
      expect(await statusOf(task)).toBe(key);
    }
  });

  it('старое событие MR после возврата в «Новую» и «открыт» после «влит»', SLOW, async () => {
    const p = await projectWith([PROD]);
    const task = await record('task', p.id);
    const m: Mr = { iid: 1, title: `Правка, закрывает AVA-${task}`, source: 'x', target: 'main' };
    await byHand(task, 'in_progress');
    await byHand(task, 'new');
    await mr(p, m, 'opened', null, '2020-01-01 10:00:00 UTC'); // было задолго до возврата
    expect(await statusOf(task)).toBe('new');
    const merged = await merge(p, m);
    expect(await statusOf(task)).toBe('review');
    await mr(p, m, 'opened', null, '2020-01-01 10:00:00 UTC');
    const panel = await recordGitPanel(task);
    expect(panel.mrs.map((x) => x.state)).toEqual(['merged']);
    expect(await statusOf(task)).toBe('review');
    await deploy(p, 'production', 'main', merged);
    expect(await release(task)).toMatchObject({ ready: true });
  });

  it('выкладка раньше push-а и раньше события MR: этап всё равно отмечен', SLOW, async () => {
    const p = await projectWith([PROD]);
    const byCommit = await record('task', p.id);
    const c = commit(`fix\n\nfixes AVA-${byCommit}`);
    await deploy(p, 'production', 'main', c.id);
    await push(p, 'main', [c]);
    expect(await release(byCommit)).toMatchObject({ ready: true });

    const byMr = await record('task', p.id);
    const merged = commit('Merge branch');
    await push(p, 'main', [merged]);
    await deploy(p, 'production', 'main', merged.id);
    await mr(p, { iid: 7, title: `Правка, закрывает AVA-${byMr}`, source: 'x', target: 'main' }, 'merged', merged.id);
    expect(await release(byMr)).toMatchObject({ ready: true });
    expect(await statusOf(byMr)).toBe('review');
  });
});

describe('выпуск из многих задач одним MR', () => {
  /**
   * Так живут репозитории Продукт: личная ветка и ветки feat/… вливаются в dev, выпуск —
   * MR «DEV to Main» из dev в main, без своей ветки и без списка задач. В нём бывает
   * больше 20 коммитов, а GitLab присылает только последние 20.
   */
  async function releaseOfMany(p: Project) {
    const tasks = [];
    for (let i = 0; i < 4; i++) tasks.push(await record('task', p.id));
    const own = tasks.slice(0, 3).map((t) => commit(`fix(users): правка, fixes AVA-${t}`));
    const noise = Array.from({ length: 25 }, (_, i) => commit(`правка без ключа ${i}`));
    await push(p, 'devuser', own, ZERO);
    await push(p, 'devuser', noise);
    await merge(p, { iid: 1, title: 'Devuser', source: 'devuser', target: 'dev', head: noise.at(-1)!.id }, [...own, ...noise]);
    const feat = commit('feat: отзывы');
    await push(p, 'feat/feedback', [feat], ZERO);
    const onDev = await merge(p, { iid: 2, title: `feat: отзывы, закрывает AVA-${tasks[3]}`, source: 'feat/feedback', target: 'dev', head: feat.id }, [feat]);
    const late = await record('task', p.id);
    const released = commit("Merge branch 'dev' into 'main'");
    await push(p, 'main', [...noise, feat, released]); // голова dev в список не попала
    await mr(p, { iid: 3, title: 'DEV to Main', source: 'dev', target: 'main', head: onDev }, 'merged', released.id);
    await merge(p, { iid: 4, title: `После выпуска, закрывает AVA-${late}`, source: 'z', target: 'dev' });
    await deploy(p, 'production', 'main', released.id);
    return { tasks, late };
  }

  it.each([['с этапом dev', [DEV, PROD]], ['dev в схеме нет', [PROD]]])('%s: на проде все задачи выпуска и только они', SLOW, async (_, stages) => {
    const p = await projectWith(stages);
    const { tasks, late } = await releaseOfMany(p);
    for (const t of tasks) expect(await release(t)).toMatchObject({ ready: true });
    expect(await release(late)).toMatchObject({ live: false });
  });
});

describe('ручное «Готово»', () => {
  it('код ещё не на проде — закрывается, в ленте след; задача без кода — без следа', SLOW, async () => {
    const p = await projectWith([DEV, PROD]);
    const early = await record('task', p.id);
    const plain = await record('task', p.id);
    const onDev = await merge(p, { iid: 1, title: `Правка, закрывает AVA-${early}`, source: 'x', target: 'dev' });
    await deploy(p, 'development/front', 'dev', onDev);
    await byHand(early, 'done');
    await byHand(plain, 'done');
    expect([await statusOf(early), await statusOf(plain)]).toEqual(['done', 'done']);
    expect(await feed(early)).toContain('закрыта, когда код ещё не на проде (дошёл до «Тест»)');
    expect(await feed(plain)).not.toContain('код ещё');
    expect(await release(plain)).toBeNull();
  });
});

describe('колонки с любыми названиями', () => {
  let p: Project;
  let columns: Record<string, number>;
  const columnOf = async (task: number): Promise<number> => Number((await pool.query(
    'SELECT column_id FROM record_locations WHERE record_id = $1', [task])).rows[0].column_id);
  async function place(task: number, column: string): Promise<void> {
    await pool.query(
      `INSERT INTO record_locations (account_id, record_id, board_id, column_id, is_primary) VALUES ($1, $2, $3, $4, true)`,
      [await accountId(), task, boards.at(-1), columns[column]]);
  }
  beforeAll(async () => {
    p = await projectWith([PROD]);
    const acc = await accountId();
    const board = Number((await pool.query(
      'INSERT INTO boards (account_id, project_id, name, move_on_status) VALUES ($1, $2, $3, true) RETURNING id', [acc, p.id, MARK])).rows[0].id);
    boards.push(board);
    const { rows } = await pool.query(
      `INSERT INTO board_columns (account_id, board_id, name, position, stage, status_key)
       SELECT $1, $2, * FROM (VALUES ('Копилка', 0, 'backlog', 'new'), ('Пилим', 1, 'active', NULL), ('Смотрит Петя', 2, 'review', NULL),
                                     ('Второй взгляд', 3, 'review', NULL), ('Отдано', 4, 'done', NULL)) v
       RETURNING id, name`, [acc, board]);
    columns = Object.fromEntries(rows.map((r) => [r.name, Number(r.id)]));
  }, 60000);

  it('карточка едет по значению колонки и не выезжает из колонки с тем же значением', SLOW, async () => {
    const task = await record('task', p.id);
    await place(task, 'Копилка');
    const c = commit(`AVA-${task} начало`);
    await push(p, 'feat/a', [c]);
    expect([await statusOf(task), await columnOf(task)]).toEqual(['in_progress', columns['Пилим']]);
    await merge(p, { iid: 1, title: `закрывает AVA-${task}`, source: 'feat/a', target: 'main' });
    expect([await statusOf(task), await columnOf(task)]).toEqual(['review', columns['Смотрит Петя']]);

    const second = await record('task', p.id);
    await place(second, 'Второй взгляд');
    await merge(p, { iid: 2, title: `закрывает AVA-${second}`, source: 'feat/b', target: 'main' });
    expect([await statusOf(second), await columnOf(second)]).toEqual(['review', columns['Второй взгляд']]);
  });

  it('человек поставил карточку в колонку дальше — событие её не возвращает', SLOW, async () => {
    const task = await record('task', p.id);
    await place(task, 'Отдано');
    await merge(p, { iid: 3, title: `закрывает AVA-${task}`, source: 'feat/c', target: 'main' });
    expect([await statusOf(task), await columnOf(task)]).toEqual(['new', columns['Отдано']]);
  });
});

describe('проект без схемы выкладки', () => {
  it('ведёт себя в точности как раньше: статусы, повтор, выкладка, закрытие', SLOW, async () => {
    for (const disabled of [false, true]) {
      const p = await project();
      if (disabled) await saveDeployScheme(p.id, { enabled: false, stages: [DEV, PROD] }, null);
      const task = await record('task', p.id);
      const c = commit(`AVA-${task} начало`);
      await push(p, 'x', [c]);
      expect(await statusOf(task)).toBe('in_progress');
      const m: Mr = { iid: 1, title: `Правка, закрывает AVA-${task}`, source: 'x', target: 'dev' };
      await mr(p, m, 'opened');
      expect(await statusOf(task)).toBe('review'); // MR открыт — сразу «На проверке»
      await byHand(task, 'in_progress');
      await mr(p, m, 'merged', sha(), '2020-01-01 10:00:00 UTC');
      expect(await statusOf(task)).toBe('review'); // возврат руками и время события значения не имеют
      await mr(p, m, 'opened');
      expect((await recordGitPanel(task)).mrs.map((x) => x.state)).toEqual(['opened']);
      await mr(p, m, 'merged', sha());

      const early = commit('раньше push-а');
      await deploy(p, 'production', 'main', early.id);
      const main = await merge(p, { iid: 2, title: `закрывает AVA-${task}`, source: 'y', target: 'main' }, [early]);
      await deploy(p, 'production', 'main', main);
      const panel = await recordGitPanel(task);
      expect(panel.release).toBeNull();
      expect(panel.deliveries).toMatchObject([{ environment: 'production', stage: 'prod', stageId: null }]);
      expect((await pool.query('SELECT link_ids FROM git_record_deliveries WHERE record_id = $1', [task])).rows).toEqual([{ link_ids: null }]);
      expect((await gitCardSummaries([task])).get(task)).toEqual({ mr: 'merged', pipeline: null, stages: ['prod'], deployFailed: false });

      const other = await record('task', p.id);
      await merge(p, { iid: 3, title: `закрывает AVA-${other}`, source: 'z', target: 'dev' });
      await byHand(other, 'done');
      const text = await feed(other);
      expect(text).not.toContain('код ещё');
      expect(text).not.toContain('можно закрыть');
    }
  });
});
