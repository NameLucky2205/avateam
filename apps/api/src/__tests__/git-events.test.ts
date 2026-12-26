// Журнал вебхука Git на живой базе (GitLab #162): повтор доставки не плодит
// строк и не обрабатывается второй раз; упавшее остаётся с ошибкой и
// повторяется; миграция 0240 идемпотентна.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { bypassConnect, pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { listEvents, processEvent, recordDelivery, resetEvent, retryFailedEvents, MAX_ATTEMPTS } from '../git/events.js';
import { integrationActor } from '../integrations/gitlab.js';

const MIGRATION_0240_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../packages/db/migrations/0240_git_repos_events.sql',
);
const HAS_MIGRATION_0240 = existsSync(MIGRATION_0240_PATH);
const SQL = HAS_MIGRATION_0240 ? readFileSync(MIGRATION_0240_PATH, 'utf8') : '';
const MARK = `gitev-${Date.now()}`;
const SLOW = { timeout: 60000 };

afterAll(async () => {
  await pool.query('DELETE FROM git_events WHERE delivery_id LIKE $1', [`${MARK}%`]);
  await pool.end();
}, 60000);

describe('git_events', () => {
  it('повторная доставка с тем же ключом — duplicate, строка одна', SLOW, async () => {
    const payload = { object_kind: 'push', commits: [] };
    const a = await recordDelivery({ deliveryId: `${MARK}-a`, eventName: 'Push Hook', payload, repoId: null });
    const b = await recordDelivery({ deliveryId: `${MARK}-a`, eventName: 'Push Hook', payload, repoId: null });
    expect(a.duplicate).toBe(false);
    expect(b).toEqual({ id: null, duplicate: true });
    const n = await pool.query('SELECT count(*)::int AS n FROM git_events WHERE delivery_id = $1', [`${MARK}-a`]);
    expect(n.rows[0].n).toBe(1);
  });

  it('применённое второй раз не обрабатывается', SLOW, async () => {
    const { id } = await recordDelivery({ deliveryId: `${MARK}-b`, eventName: 'Push Hook', payload: { object_kind: 'push' }, repoId: null });
    let calls = 0;
    const handler = async () => { calls++; return { touched: [] }; };
    expect(await processEvent(id!, handler)).toBe('applied');
    expect(await processEvent(id!, handler)).toBe('skipped');
    expect(calls).toBe(1);
    const row = (await listEvents(200)).find((e) => e.id === id);
    expect(row?.appliedAt).toBeTruthy();
    expect(row?.result).toEqual({ touched: [] });
  });

  it('ошибка обработки остаётся в журнале, повтор — после сброса', SLOW, async () => {
    const { id } = await recordDelivery({ deliveryId: `${MARK}-c`, eventName: 'Push Hook', payload: { object_kind: 'push' }, repoId: null });
    const boom = async () => { throw new Error('упало'); };
    expect(await processEvent(id!, boom)).toBe('failed');
    const row = (await listEvents(200)).find((e) => e.id === id);
    expect(row?.error).toBe('упало');
    expect(row?.appliedAt).toBeNull();
    for (let i = 1; i < MAX_ATTEMPTS; i++) await processEvent(id!, boom);
    expect(await processEvent(id!, async () => 'ok')).toBe('skipped'); // попытки кончились
    expect(await resetEvent(id!)).toBe(true);
    expect(await processEvent(id!, async () => 'ok')).toBe('applied');
    expect(await resetEvent(id!)).toBe(false); // применённое не сбрасывается
  });

  it('сломанные видны отдельно и повторяются по порядку прихода (#403)', SLOW, async () => {
    const ids: number[] = [];
    for (const key of ['e', 'f', 'g']) {
      const { id } = await recordDelivery({ deliveryId: `${MARK}-${key}`, eventName: 'Issue Hook', payload: { object_kind: 'issue' }, repoId: null });
      ids.push(id!);
    }
    const [open, close, fine] = ids as [number, number, number];
    const boom = async () => { throw new Error('упало'); };
    for (const id of [open, close]) for (let i = 0; i < MAX_ATTEMPTS; i++) await processEvent(id, boom);
    await processEvent(fine, async () => 'ok');
    const mine = async () => (await listEvents(200, true)).map((e) => e.id).filter((id) => ids.includes(id));
    expect(await mine()).toEqual([close, open]);

    const seen: number[] = [];
    const stubborn = async (ev: { id: number }) => {
      if (!ids.includes(ev.id)) throw new Error('чужое событие теста не трогаем');
      seen.push(ev.id);
      if (ev.id === open) throw new Error('упало снова');
      return 'ok';
    };
    const first = await retryFailedEvents(stubborn);
    expect(seen).toEqual([open, close]);
    expect(first.applied).toBe(1);
    expect(first.failed).toBeGreaterThanOrEqual(1);
    expect(await mine()).toEqual([open]);
    expect((await listEvents(200, true)).find((e) => e.id === open)?.error).toBe('упало снова');
  });

  it('событие без автора подписывает бот интеграции, не пользователь 1', SLOW, async () => {
    const acc = await accountId();
    const bot = await pool.query(`SELECT id FROM users WHERE account_id = $1 AND login = 'gitlab-bot'`, [acc]);
    const actor = await integrationActor();
    if (bot.rows[0]) expect(actor).toBe(Number(bot.rows[0].id));
    else expect(actor).toBeGreaterThan(0);
  });
});

describe.runIf(HAS_MIGRATION_0240)('миграция 0240', () => {
  it('повторный прогон ничего не добавляет', SLOW, async () => {
    const c = await bypassConnect();
    try {
      await c.query('BEGIN');
      await c.query(SQL);
      const count = async () => (await c.query(
        `SELECT (SELECT count(*) FROM git_repos)::int AS repos, (SELECT count(*) FROM git_repo_aliases)::int AS aliases,
                (SELECT count(*) FROM users WHERE login = 'gitlab-bot')::int AS bots`)).rows[0];
      const first = await count();
      await c.query(SQL);
      expect(await count()).toEqual(first);
      const primary = await c.query(`SELECT base_url, project_path FROM git_repos WHERE is_primary AND origin = '0240'`);
      for (const r of primary.rows) {
        expect(r.base_url).toMatch(/^https:\/\//);
        expect(r.project_path).toBeTruthy();
      }
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });
});
