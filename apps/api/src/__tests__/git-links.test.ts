// Связи задачи с кодом на живой базе (GitLab #163, #167): ссылка строится из
// настройки репозитория, один коммит — одна строка при любой длине хеша, старые
// ссылки из data._commits переносятся миграцией 0242 без старого сервера.
import type pg from 'pg';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bypassConnect, pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { attachCommit, detachCommit } from '../record-commits.js';
import { linkCommit, moveGitLinks, recordGitLinks } from '../git/links.js';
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

interface MovedLinkRow {
  record_id: number;
  repo_id: number;
  kind: 'commit' | 'branch' | 'mr';
  ref: string;
  title: string;
  author: string | null;
  agent: string | null;
  agent_user_id: number | null;
  created_by: number | null;
  source: string;
  state: string | null;
  target_branch: string | null;
  head_sha: string | null;
  landed_at: Date | string | null;
  landed_event_id: number | string | null;
  notified_at: Date | string | null;
  missing: boolean;
  legacy: unknown;
  resolving: boolean;
}

async function withMoveTx<T>(
  fn: (c: pg.PoolClient, acc: number, sourceId: number, targetId: number) => Promise<T>,
): Promise<T> {
  const acc = await accountId();
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const createTask = async (suffix: string): Promise<number> => Number((await c.query<{ id: number }>(
      `INSERT INTO records (account_id, object_type_id, title, author_id)
       SELECT $1, ot.id, $2, $3 FROM object_types ot WHERE ot.account_id = $1 AND ot.key = 'task' RETURNING id`,
      [acc, `${MARK} ${suffix}`, userId],
    )).rows[0]!.id);
    const sourceId = await createTask('move-src');
    const targetId = await createTask('move-tgt');
    return await fn(c, acc, sourceId, targetId);
  } finally {
    await c.query('ROLLBACK');
    c.release();
  }
}

describe('moveGitLinks (PostgreSQL #644, #645)', () => {
  const SHA_A = '11223344556677889900aabbccddeeff00112233';
  const SHA_B = 'ffeeddccbbaa99887766554433221100ffeeddcc';

  it('сливает 7-значный и 40-значный SHA в обоих направлениях с повышением до 40 знаков и удалением дубля', SLOW, async () => {
    await withMoveTx(async (c, acc, sourceId, targetId) => {
      // Направление 1: в источнике 40 знаков, в цели 7 → цель повышается до 40.
      await c.query(
        `INSERT INTO git_links (account_id, record_id, repo_id, kind, ref, title, source, resolving)
         VALUES ($1, $2, $4, 'commit', $5, 'Полный из источника', 'webhook', true),
                ($1, $3, $4, 'commit', $6, 'Короткий в цели', 'manual', false)`,
        [acc, sourceId, targetId, repoId, SHA_A, SHA_A.slice(0, 7)],
      );
      // Направление 2: в источнике 7 знаков, в цели 40 → цель сохраняет 40, дубль удаляется.
      await c.query(
        `INSERT INTO git_links (account_id, record_id, repo_id, kind, ref, title, source, resolving)
         VALUES ($1, $2, $4, 'commit', $5, 'Короткий из источника', 'manual', true),
                ($1, $3, $4, 'commit', $6, '', 'manual', false)`,
        [acc, sourceId, targetId, repoId, SHA_B.slice(0, 7), SHA_B],
      );

      await moveGitLinks(c, sourceId, targetId);

      const srcRows = (await c.query<MovedLinkRow>('SELECT * FROM git_links WHERE record_id = $1', [sourceId])).rows;
      const tgtRows = (await c.query<MovedLinkRow>('SELECT * FROM git_links WHERE record_id = $1 ORDER BY ref', [targetId])).rows;
      expect(srcRows).toHaveLength(0);
      expect(tgtRows).toHaveLength(2);

      const rowA = tgtRows.find((r) => r.ref === SHA_A);
      const rowB = tgtRows.find((r) => r.ref === SHA_B);
      expect(rowA).toMatchObject({
        ref: SHA_A,
        title: 'Короткий в цели',
        source: 'webhook',
        resolving: true,
      });
      expect(rowB).toMatchObject({
        ref: SHA_B,
        title: 'Короткий из источника',
        resolving: true,
      });
    });
  });

  it('объединяет resolving = t.resolving OR s.resolving и сохраняет метаданные/метки времени при коллизии', SLOW, async () => {
    await withMoveTx(async (c, acc, sourceId, targetId) => {
      const earlierLanded = '2026-12-20T10:00:00.000Z';
      const laterLanded = '2026-12-20T12:00:00.000Z';
      const notifiedAt = '2026-12-20T09:00:00.000Z';
      const tgtNotifiedAt = '2026-12-19T08:00:00.000Z';

      // Коллизия 1: цель пустая (resolving=false, missing=true, более поздний landed_at),
      // источник заполнен (resolving=true, webhook, метаданные, более ранний landed_at/event_id).
      await c.query(
        `INSERT INTO git_links (
           account_id, record_id, repo_id, kind, ref, title, author, agent, agent_user_id, created_by,
           source, landed_at, landed_event_id, notified_at, missing, legacy, resolving
         ) VALUES
           ($1, $2, $4, 'commit', $5, 'Fixes merge', 'dev-src', 'Claude', $6, $6,
            'webhook', $7::timestamptz, 500, $8::timestamptz, false, '{"origin":"src"}'::jsonb, true),
           ($1, $3, $4, 'commit', $5, '', NULL, NULL, NULL, NULL,
            'manual', $9::timestamptz, 600, NULL, true, NULL, false)`,
        [acc, sourceId, targetId, repoId, SHA_A, userId, earlierLanded, notifiedAt, laterLanded],
      );

      // Коллизия 2: у цели уже resolving=true и заполненные title/author/notified_at — не затираются.
      await c.query(
        `INSERT INTO git_links (
           account_id, record_id, repo_id, kind, ref, title, author, source, landed_at, landed_event_id, notified_at, resolving
         ) VALUES
           ($1, $2, $4, 'commit', $5, 'Чужой заголовок', 'other-dev', 'manual', NULL, NULL, $7::timestamptz, false),
           ($1, $3, $4, 'commit', $5, 'Заголовок цели', 'tgt-dev', 'agent', $6::timestamptz, 400, $8::timestamptz, true)`,
        [acc, sourceId, targetId, repoId, SHA_B, earlierLanded, notifiedAt, tgtNotifiedAt],
      );

      await moveGitLinks(c, sourceId, targetId);

      const srcRows = (await c.query<MovedLinkRow>('SELECT * FROM git_links WHERE record_id = $1', [sourceId])).rows;
      const tgtRows = (await c.query<MovedLinkRow>('SELECT * FROM git_links WHERE record_id = $1 ORDER BY ref', [targetId])).rows;
      expect(srcRows).toHaveLength(0);
      expect(tgtRows).toHaveLength(2);

      const rowA = tgtRows.find((r) => r.ref === SHA_A)!;
      expect(rowA).toMatchObject({
        resolving: true,
        source: 'webhook',
        title: 'Fixes merge',
        author: 'dev-src',
        agent: 'Claude',
        missing: false,
        legacy: { origin: 'src' },
      });
      expect(Number(rowA.agent_user_id)).toBe(userId);
      expect(Number(rowA.created_by)).toBe(userId);
      expect(Number(rowA.landed_event_id)).toBe(500);
      expect(new Date(rowA.landed_at!).toISOString()).toBe(earlierLanded);
      expect(new Date(rowA.notified_at!).toISOString()).toBe(notifiedAt);

      const rowB = tgtRows.find((r) => r.ref === SHA_B)!;
      expect(rowB).toMatchObject({
        resolving: true,
        source: 'agent',
        title: 'Заголовок цели',
        author: 'tgt-dev',
      });
      expect(Number(rowB.landed_event_id)).toBe(400);
      expect(new Date(rowB.landed_at!).toISOString()).toBe(earlierLanded);
      expect(new Date(rowB.notified_at!).toISOString()).toBe(tgtNotifiedAt);
    });
  });

  it('сопоставляет MR строго по точному номеру (!1 и !12 не коллидируют) и не смешивает разные репозитории', SLOW, async () => {
    await withMoveTx(async (c, acc, sourceId, targetId) => {
      const otherRepoId = Number((await c.query<{ id: number }>(
        `INSERT INTO git_repos (account_id, provider, base_url, project_path, title, origin)
         VALUES ($1, 'gitlab', 'https://git.test.local', $2, 'other', 'manual') RETURNING id`,
        [acc, `${MARK}/other-repo`],
      )).rows[0]!.id);

      await c.query(
        `INSERT INTO git_links (
           account_id, record_id, repo_id, kind, ref, title, source, state, target_branch, head_sha, resolving
         ) VALUES
           ($1, $2, $4, 'mr', '12', 'MR !12', 'webhook', 'opened', 'main', NULL, true),
           ($1, $2, $4, 'mr', '1', 'MR !1 src', 'webhook', 'merged', 'main', $6, true),
           ($1, $3, $4, 'mr', '1', 'MR !1 tgt', 'webhook', 'opened', NULL, NULL, false),
           ($1, $2, $5, 'commit', $7, 'Другой репо', 'manual', NULL, NULL, NULL, true),
           ($1, $3, $4, 'commit', $6, 'Основной репо', 'manual', NULL, NULL, NULL, false)`,
        [acc, sourceId, targetId, repoId, otherRepoId, SHA_A, SHA_A.slice(0, 7)],
      );

      await moveGitLinks(c, sourceId, targetId);

      const srcRows = (await c.query<MovedLinkRow>('SELECT * FROM git_links WHERE record_id = $1', [sourceId])).rows;
      const tgtRows = (await c.query<MovedLinkRow>('SELECT * FROM git_links WHERE record_id = $1', [targetId])).rows;
      expect(srcRows).toHaveLength(0);
      expect(tgtRows).toHaveLength(4);

      const mr1 = tgtRows.find((r) => r.kind === 'mr' && r.ref === '1');
      const mr12 = tgtRows.find((r) => r.kind === 'mr' && r.ref === '12');
      expect(mr1).toMatchObject({
        title: 'MR !1 tgt',
        state: 'merged',
        target_branch: 'main',
        head_sha: SHA_A,
        resolving: true,
      });
      expect(mr12).toMatchObject({
        title: 'MR !12',
        state: 'opened',
        resolving: true,
      });

      const mainCommit = tgtRows.find((r) => r.kind === 'commit' && Number(r.repo_id) === repoId);
      const otherCommit = tgtRows.find((r) => r.kind === 'commit' && Number(r.repo_id) === otherRepoId);
      expect(mainCommit).toMatchObject({ ref: SHA_A, resolving: false });
      expect(otherCommit).toMatchObject({ ref: SHA_A.slice(0, 7), resolving: true });
    });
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
