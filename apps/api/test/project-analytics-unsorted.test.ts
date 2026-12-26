import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import type { Viewer } from '../src/records.js';
import { projectDetail, projectRows } from '../src/dev/project-analytics.js';
import { testActorId } from './task-fixture.js';

/**
 * GitLab #168 на живой базе: «Просрочено» у проекта не считает перенесённые из
 * Planfix/Weeek задачи без исполнителя в AVATEAM — они идут отдельной цифрой
 * «не разобрано», а вместе дают то же, что «Задачи → Просроченные».
 */
const MARK = `UNSORTED${Date.now()}`;
const SLOW = { timeout: 60000 };
const PAST = '2026-01-10T12:00:00.000Z';

let acc = 0;
let actor = 0;
let owner: Viewer;
let projectId = 0;
const ids: number[] = [];

async function task(title: string, data: Record<string, unknown>, assignee: number | null): Promise<number> {
  const id = Number((await pool.query(
    `INSERT INTO records (account_id, object_type_id, title, author_id, project_id, due_at, data, status_id)
     SELECT $1, ot.id, $2, $3, $4, $5, $6::jsonb,
            (SELECT s.id FROM statuses s WHERE s.status_set_id = ot.status_set_id AND s.key = 'in_progress')
       FROM object_types ot WHERE ot.account_id = $1 AND ot.key = 'task' RETURNING id`,
    [acc, `${MARK} ${title}`, actor, projectId, PAST, JSON.stringify(data)])).rows[0].id);
  if (assignee != null) {
    await pool.query(`INSERT INTO record_assignees (record_id, user_id, role) VALUES ($1, $2, 'assignee')`, [id, assignee]);
  }
  ids.push(id);
  return id;
}

beforeAll(async () => {
  acc = await accountId();
  actor = await testActorId();
  owner = { userId: actor, role: 'owner', isStaff: true };
  projectId = Number((await pool.query(`INSERT INTO records (account_id, object_type_id, title, author_id)
      SELECT $1, id, $2, $3 FROM object_types WHERE account_id=$1 AND key='project' LIMIT 1 RETURNING id`,
  [acc, `${MARK} проект`, actor])).rows[0].id);
  await task('своя просроченная', {}, actor);
  await task('из Planfix, ничья', { _planfix: { id: 1 } }, null);
  await task('из Weeek, ничья', { _weeekId: 'w1' }, null);
  // Разобранная: перенесена, но исполнитель в AVATEAM назначен — это настоящая просрочка.
  await task('из Planfix, назначена', { _planfix: { id: 2 } }, actor);
});

afterAll(async () => {
  try {
    await pool.query('DELETE FROM record_assignees WHERE record_id = ANY($1::bigint[])', [ids]);
    await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [[...ids, projectId]]);
  } catch {
    /* ignore cleanup failure */
  }
});

describe('«Просрочено» и «не разобрано» у проекта (GitLab #168)', () => {
  it('показывает назначения проекта и по одной ссылке на коммит видимых задач', SLOW, async () => {
    const path = 'test/' + MARK.toLowerCase();
    const repo = (await pool.query(
      "INSERT INTO git_repos(account_id,base_url,project_path) VALUES($1,'https://git.example.test',$2) RETURNING id",
      [acc, path],
    )).rows[0].id;
    try {
      await pool.query("INSERT INTO record_assignees(record_id,user_id,role) VALUES($1,$2,'auditor')", [projectId, actor]);
      await pool.query(`INSERT INTO git_links(account_id,record_id,repo_id,kind,ref,missing)
        VALUES ($1,$2,$3,'commit','aa11bb22',false),($1,$4,$3,'commit','aa11bb22',false),
               ($1,$4,$3,'commit','cc33dd44',true)`, [acc, ids[0], repo, ids[1]]);
      const detail = await projectDetail(projectId, 4, owner);
      expect(detail?.members).toMatchObject([{ userId: actor, role: 'auditor' }]);
      const url = 'https://git.example.test/' + path;
      expect(detail?.repositories).toEqual([{ name: path, url, latest: [
        { kind: 'commit', ref: 'aa11bb22', url: url + '/-/commit/aa11bb22' },
      ] }]);
    } finally {
      await pool.query('DELETE FROM git_links WHERE repo_id=$1 AND account_id=$2', [repo, acc]);
      await pool.query('DELETE FROM git_repos WHERE id=$1 AND account_id=$2', [repo, acc]);
      await pool.query("DELETE FROM record_assignees WHERE record_id=$1 AND user_id=$2 AND role='auditor'", [projectId, actor]);
    }
  });

  it('список проектов: неразобранные перенесённые — отдельно', SLOW, async () => {
    const row = (await projectRows(4, owner)).find((r) => r.projectId === projectId);
    expect(row?.tasks).toMatchObject({ open: 4, overdue: 2, unsorted: 2 });
  });

  it('разбор проекта объясняет пустой «Кто делает»: сколько без исполнителя и откуда', SLOW, async () => {
    const detail = await projectDetail(projectId, 4, owner);
    expect(detail?.tasks).toMatchObject({ overdue: 2, unsorted: 2, unassigned: 2, unassignedImported: 2 });
  });
});
