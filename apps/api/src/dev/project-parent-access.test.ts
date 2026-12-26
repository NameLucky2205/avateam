// Закрытый родитель проекта не выдаётся ни номером, ни названием, а сохранение
// настроек чужую связь не снимает (GitLab #386). На настоящей PostgreSQL.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool, runWithAccount } from '../db.js';
import { createRecord, type Viewer } from '../records.js';
import { projectDetail, projectRows } from './project-analytics.js';
import { getProjectCode, saveProjectCode } from './project-code.js';
import { visibleProjectsAmong } from './visible-projects.js';

const SLOW = 90_000;

describe('закрытый родитель проекта (#386)', () => {
  const tag = `parent-access-${Date.now()}`;
  const run = <T>(fn: () => Promise<T>): Promise<T> => runWithAccount(1, fn);
  let owner: Viewer;
  let member: Viewer;
  let hidden: number;
  let open: number;
  let child: number;

  async function project(name: string, mode: 'all' | 'private'): Promise<number> {
    const rec = await createRecord({ objectTypeKey: 'project', title: `${name} ${tag}`, data: {}, assigneeIds: [] }, owner.userId);
    const id = Number(rec.id);
    await pool.query(
      `INSERT INTO project_access (project_id, account_id, owner_id, mode) VALUES ($1, 1, $2, $3)
       ON CONFLICT (project_id) DO UPDATE SET mode = EXCLUDED.mode`, [id, owner.userId, mode]);
    return id;
  }
  const storedParent = async (): Promise<number | null> => {
    const { rows } = await pool.query<{ p: string | null }>('SELECT parent_project_id AS p FROM project_code WHERE project_id = $1', [child]);
    return rows[0]?.p == null ? null : Number(rows[0].p);
  };
  const form = (extra: Record<string, unknown>) => ({ kind: 'internal', codeMode: null, externalUrl: '', repoIds: [], ...extra });

  beforeAll(() => run(async () => {
    const boss = (await pool.query<{ id: number }>(
      `SELECT id FROM users WHERE account_id = 1 AND role = 'owner' AND status = 'active' ORDER BY id LIMIT 1`)).rows[0]!;
    owner = { userId: Number(boss.id), role: 'owner', isStaff: true };
    const other = (await pool.query<{ id: number }>(
      `INSERT INTO users (account_id, login, name, role, status) VALUES (1, $1, 'Сотрудник', 'member', 'active') RETURNING id`, [tag])).rows[0]!;
    member = { userId: Number(other.id), role: 'member', isStaff: true };
    hidden = await project('Закрытый продукт', 'private');
    open = await project('Открытый продукт', 'all');
    child = await project('Часть', 'all');
    // Без задач проекта нет в списке «Проекты».
    await createRecord({ objectTypeKey: 'task', title: `Задача ${tag}`, projectId: child, data: { _dev: true }, assigneeIds: [] }, owner.userId);
  }), SLOW);

  afterAll(() => run(async () => {
    const ids = [hidden, open, child];
    await pool.query('DELETE FROM record_actions WHERE record_id IN (SELECT id FROM records WHERE project_id = ANY($1::bigint[]) OR id = ANY($1::bigint[]))', [ids]);
    await pool.query('DELETE FROM records WHERE account_id = 1 AND project_id = ANY($1::bigint[])', [ids]);
    await pool.query('DELETE FROM records WHERE account_id = 1 AND id = ANY($1::bigint[])', [ids]);
    await pool.query('DELETE FROM users WHERE account_id = 1 AND login = $1', [tag]);
  }), SLOW);

  it('номер закрытого родителя не приходит ни в настройках, ни в списке, ни в карточке', () => run(async () => {
    await saveProjectCode(child, form({ parentId: hidden }), owner);
    expect((await getProjectCode(child, owner)).parentId).toBe(hidden);
    expect((await getProjectCode(child, member)).parentId).toBeNull();

    const rowOf = async (viewer: Viewer) => (await projectRows(6, viewer)).find((r) => r.projectId === child);
    expect((await rowOf(owner))?.parentId).toBe(hidden);
    const seen = await rowOf(member);
    expect(seen).toBeDefined();
    expect(seen?.parentId).toBeNull();

    const detail = await projectDetail(child, 6, member);
    expect(detail?.code.parentId).toBeNull();
    expect(JSON.stringify([seen, detail])).not.toContain('Закрытый продукт');
  }), SLOW);

  it('сохранение с «верхним уровнем» закрытую связь не снимает, остальное сохраняет', () => run(async () => {
    const saved = await saveProjectCode(child, form({ parentId: null, summary: 'Новое описание' }), member);
    expect(saved).toMatchObject({ parentId: null, summary: 'Новое описание' });
    expect(await storedParent()).toBe(hidden);
  }), SLOW);

  it('кто родителя видит, связь снимает и меняет как раньше', () => run(async () => {
    await saveProjectCode(child, form({ parentId: open }), owner);
    expect((await getProjectCode(child, member)).parentId).toBe(open);
    await saveProjectCode(child, form({ parentId: null }), member);
    expect(await storedParent()).toBeNull();
  }), SLOW);

  it('удалённый родитель и запись, которая не проект, видимыми не считаются', () => run(async () => {
    const task = (await pool.query<{ id: string }>('SELECT id FROM records WHERE project_id = $1 LIMIT 1', [child])).rows[0]!;
    expect([...await visibleProjectsAmong(member, [hidden, open, Number(task.id), null])]).toEqual([open]);
    await pool.query('UPDATE records SET deleted_at = now() WHERE id = $1', [open]);
    expect((await visibleProjectsAmong(owner, [open])).size).toBe(0);
    await pool.query('UPDATE records SET deleted_at = NULL WHERE id = $1', [open]);
  }), SLOW);
});
