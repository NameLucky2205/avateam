// Связи задачи с кодом на живой базе (GitLab #163, #167): ссылка строится из
// настройки репозитория, один коммит — одна строка при любой длине хеша, старые
// ссылки из data._commits переносятся миграцией 0242 без старого сервера.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bypassConnect, pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { attachCommit, detachCommit } from '../record-commits.js';
import { linkCommit, recordGitLinks } from '../git/links.js';
import { ensureRepo, updateRepo } from '../git/repos.js';

const MIG_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../../../packages/db/migrations');
const MIG = (name: string) => readFileSync(join(MIG_DIR, name), 'utf8');
const HAS_MIG_0240_0242 = existsSync(join(MIG_DIR, '0240_git_repos_events.sql'))
  && existsSync(join(MIG_DIR, '0242_git_links_from_commits.sql'));
const MARK = `gitlinks${Date.now()}`;
const SLOW = { timeout: 60000 };
const FULL = '9ef7d92e7c5f1d2a3b4c5d6e7f8091a2b3c4d5e6';
let recordId = 0;
let userId = 0;
let repoId = 0;

beforeAll(async () => {
  const acc = await accountId();
  userId = Number((await pool.query(
    `INSERT INTO users (account_id, login, name, role) VALUES ($1, $2, 'Тест', 'admin') RETURNING id`, [acc, `${MARK}u`],
  )).rows[0].id);
  recordId = Number((await pool.query(
    `INSERT INTO records (account_id, object_type_id, title, author_id)
     SELECT $1, ot.id, $2, $3 FROM object_types ot WHERE ot.account_id = $1 AND ot.key = 'task' RETURNING id`,
    [acc, `${MARK} задача`, userId],
  )).rows[0].id);
  repoId = (await ensureRepo({ provider: 'gitlab', baseUrl: 'https://git.test.local', projectPath: `${MARK}/app` }, 'manual')).id;
}, 60000);

afterAll(async () => {
  await pool.query('DELETE FROM git_links WHERE record_id = $1', [recordId]);
  await pool.query('DELETE FROM records WHERE id = $1', [recordId]);
  await pool.query(`DELETE FROM git_repos WHERE project_path LIKE $1`, [`${MARK}%`]);
  await pool.query('DELETE FROM users WHERE id = $1', [userId]);
  await pool.end();
}, 60000);

describe('git_links', () => {
  it('короткий и полный хеш одного коммита — одна строка с полным хешем', SLOW, async () => {
    await linkCommit({ recordId, repoId, sha: FULL.slice(0, 7), title: '', author: 'Клод', source: 'agent' });
    await linkCommit({ recordId, repoId, sha: FULL.slice(0, 10), title: 'Правка', author: null, agent: 'Claude', source: 'webhook' });
    await linkCommit({ recordId, repoId, sha: FULL, source: 'manual' });
    const { commits } = await recordGitLinks(recordId);
    expect(commits).toHaveLength(1);
    expect(commits[0]).toMatchObject({
      fullSha: FULL, sha: FULL.slice(0, 10), title: 'Правка', author: 'Клод', agent: 'Claude', source: 'webhook',
      url: `https://git.test.local/${MARK}/app/-/commit/${FULL}`,
    });
  });

  it('ссылка строится из настройки: сменили сервер — сменилась ссылка', SLOW, async () => {
    await updateRepo(repoId, { baseUrl: 'https://code.test.local' });
    const { commits } = await recordGitLinks(recordId);
    expect(commits[0]!.url).toBe(`https://code.test.local/${MARK}/app/-/commit/${FULL}`);
    await updateRepo(repoId, { baseUrl: 'https://git.test.local' });
  });

  it('«+ коммит» по адресу: хранится хеш, адрес не хранится; снять можно коротким хешем', SLOW, async () => {
    const sha = 'abcdef1234567890abcdef1234567890abcdef12';
    const list = await attachCommit({ recordId, url: `https://git.test.local/${MARK}/app/-/commit/${sha}`, actorId: userId });
    expect(list.map((c) => c.fullSha)).toContain(sha);
    const row = await pool.query(`SELECT * FROM git_links WHERE record_id = $1 AND ref = $2`, [recordId, sha]);
    expect(row.rows[0].source).toBe('manual');
    expect(JSON.stringify(row.rows[0])).not.toContain('https://');
    const after = await detachCommit(recordId, sha.slice(0, 7));
    expect(after.map((c) => c.fullSha)).not.toContain(sha);
    await expect(detachCommit(recordId, sha.slice(0, 7))).rejects.toMatchObject({ status: 404 });
  });

  it('не ссылка на коммит — понятный отказ 400', SLOW, async () => {
    await expect(attachCommit({ recordId, url: 'https://git.test.local/a/b/-/issues/1', actorId: userId }))
      .rejects.toMatchObject({ status: 400 });
    await expect(attachCommit({ recordId, url: 'javascript:alert(1)', actorId: userId }))
      .rejects.toMatchObject({ status: 400 });
  });
});

describe.runIf(HAS_MIG_0240_0242)('миграция 0242: data._commits → git_links', () => {
  it('старый сервер → основной репозиторий, дубли склеены, не найденное помечено, повтор пустой', SLOW, async () => {
    const c = await bypassConnect();
    try {
      await c.query('BEGIN');
      await c.query(MIG('0240_git_repos_events.sql'));
      const acc = Number((await c.query('SELECT min(id) AS id FROM accounts')).rows[0].id);
      const testRepoId = Number((await c.query(
        `INSERT INTO git_repos (account_id, provider, base_url, project_path, title, origin)
         VALUES ($1, 'gitlab', 'https://git.example.com', $2, 'product', 'test') RETURNING id`,
        [acc, `${MARK}/product`])).rows[0].id);
      await c.query(
        `INSERT INTO git_repo_aliases (account_id, repo_id, base_url, project_path, note)
         VALUES ($1, $2, 'https://old-git.example.com', $3, 'test alias'),
                ($1, $2, 'https://github.com', $4, 'test mirror')`,
        [acc, testRepoId, `${MARK}-old/product`, `${MARK}-org/product`]);
      const commits = [
        { sha: FULL.slice(0, 10), url: `https://old-git.example.com/${MARK}-old/product/-/commit/${FULL}`,
          title: 'Починка', author: 'dev-user', agent: 'Claude Opus 5', at: '2026-09-10T18:42:29.389Z' },
        { sha: FULL.slice(0, 7), url: `https://git.example.com/${MARK}/product/-/commit/${FULL.slice(0, 7)}`,
          title: '', author: 'Клод Разработчик', at: '2026-09-10T18:43:14.423Z' },
        { sha: '70beb66f4c', url: `https://github.com/${MARK}-org/product/commit/70beb66f4c`, title: 'Зеркало', author: null },
        { sha: '20da6ab2b3', url: `https://archive-git.example.com/${MARK}-legacy/app/-/commit/20da6ab2b3fc16ad497ddecf8650524dc3f578f4`,
          title: 'Архивный репозиторий', author: null },
      ];
      const rec = Number((await c.query(
        `INSERT INTO records (account_id, object_type_id, title, data)
         SELECT $1, ot.id, $2, jsonb_build_object('_commits', $3::jsonb) FROM object_types ot
          WHERE ot.account_id = $1 AND ot.key = 'task' RETURNING id`,
        [acc, `${MARK} перенос`, JSON.stringify(commits)])).rows[0].id);

      await c.query(MIG('0242_git_links_from_commits.sql'));
      const links = async () => (await c.query(
        `SELECT l.ref, l.title, l.author, l.agent, l.missing, r.base_url, r.project_path, l.legacy
           FROM git_links l JOIN git_repos r ON r.id = l.repo_id WHERE l.record_id = $1 ORDER BY l.ref`, [rec])).rows;
      const first = await links();
      expect(first).toHaveLength(3);
      const main = first.find((l) => l.ref === FULL)!;
      expect(`${main.base_url}/${main.project_path}`).toBe(`https://git.example.com/${MARK}/product`);
      expect(main).toMatchObject({ title: 'Починка', author: 'dev-user', agent: 'Claude Opus 5', missing: false });
      expect(main.legacy.entries).toHaveLength(2);
      const mirror = first.find((l) => l.ref === '70beb66f4c')!;
      expect(`${mirror.base_url}/${mirror.project_path}`).toBe(`https://git.example.com/${MARK}/product`);
      const archived = first.find((l) => l.ref.startsWith('20da6ab2b3'))!;
      expect(archived.base_url).toBe('https://archive-git.example.com');

      await c.query(MIG('0242_git_links_from_commits.sql'));
      expect(await links()).toHaveLength(3);
      const kept = (await c.query(`SELECT data->'_commits' AS commits FROM records WHERE id = $1`, [rec])).rows[0].commits;
      expect(kept).toHaveLength(4); // исходный JSON не тронут — журнал отката
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });
});
