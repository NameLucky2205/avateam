import { describe, expect, it } from 'vitest';
import { pool, runWithAccount } from '../src/db.js';
import { milestonePercent, readRoadmap, roadmapLinks } from '../src/dev/roadmap.js';
import { goalProgress, saveRoadmapGoal, type GoalInput } from '../src/dev/roadmap-goals.js';
import {
  cloneRecord, createRecord, deleteRecord, getRecord, moveRecord, recordReadScopeSql,
  restoreRecord, setStatus, updateRecord, type Viewer,
} from '../src/records.js';
import { TEST_DUE_AT } from './task-fixture.js';
import { goalSchema } from '../src/routes/dev-roadmap-routes.js';

const input: GoalInput = { title: 'Пилот', quarter: '2027-Q1', state: 'planned', health: null, projectIds: [] };

describe('Роадмап без БД', () => {
  it('проверяет год, квартал, список проектов и запрещает подмену владельца', () => {
    expect(goalSchema.safeParse(input).success).toBe(true);
    for (const patch of [
      { quarter: '2027-Q5' }, { quarter: 'Q1' }, { title: '  ' }, { ownerId: 50 },
      { state: 'done' }, { health: 'unknown' }, { projectIds: [0] }, { projectIds: Array(501).fill(1) },
    ]) expect(goalSchema.safeParse({ ...input, ...patch }).success).toBe(false);
  });

  it('не включает закрытые правами и отменённые проекты в прогресс, не дублирует проект', () => {
    const visible = new Map([
      [1, { done: true, cancelled: false }], [2, { done: false, cancelled: false }],
      [3, { done: true, cancelled: true }],
    ]);
    expect(goalProgress([1, 1, 2, 3, 42], visible)).toEqual({ projectIds: [1, 2, 3], percent: 50 });
    expect(goalProgress([3, 42], visible)).toEqual({ projectIds: [3], percent: null });
    expect(goalProgress([], visible).percent).toBeNull();
  });

  it('сворачивает встречные записи связи и скрывает ребро с недоступным концом', () => {
    const edges = roadmapLinks([
      { fromId: 1, toId: 2, kind: 'blocks' }, { fromId: 2, toId: 1, kind: 'depends' },
      { fromId: 2, toId: 3, kind: 'blocks' }, { fromId: 3, toId: 1, kind: 'depends' },
    ], new Set([1, 2]));
    expect(edges).toEqual([{ before: 1, after: 2 }]);
  });

  it('для вех без подзадач использует статус, дробный процент округляет вниз', () => {
    expect(milestonePercent({ total: 0, completed: 0, done: true })).toBe(100);
    expect(milestonePercent({ total: 0, completed: 0, done: false })).toBe(0);
    expect(milestonePercent({ total: 3, completed: 2, done: false })).toBe(66);
  });

  it('отказывает внешнему пользователю до запросов данных', async () => {
    const viewer: Viewer = { userId: 1, role: 'member', isStaff: false };
    expect(recordReadScopeSql(viewer, [], { hiddenIds: [], memberProjectIds: [] })).toContain("internal_type.key='goal'");
    await expect(readRoadmap(viewer)).rejects.toMatchObject({ status: 403 });
    await expect(saveRoadmapGoal(viewer, input)).rejects.toMatchObject({ status: 403 });
  });
});

const SLOW = { timeout: 60_000 };
it('показывает цель без скрытого проекта и ограничивает подтверждение результата владельцем', SLOW, async () => {
  await runWithAccount(1, async () => {
    const tag = 'roadmap-' + Date.now();
    const ids: number[] = [];
    const owner = (await pool.query<{ id: number }>(
      "SELECT id FROM users WHERE account_id=1 AND role='owner' AND status='active' ORDER BY id LIMIT 1",
    )).rows[0]!;
    const admin: Viewer = { userId: Number(owner.id), role: 'owner', isStaff: true };
    const reader = (await pool.query<{ id: number }>(
      `INSERT INTO users (account_id,login,name,role,status,kind,type)
       VALUES (1,$1,'Читатель','member','active','staff','user') RETURNING id`, [tag],
    )).rows[0]!;
    const member: Viewer = { userId: Number(reader.id), role: 'member', isStaff: true };
    try {
      const project = await createRecord({
        objectTypeKey: 'project', title: 'Закрытый ' + tag, data: {},
        projectVisibility: { mode: 'private', userIds: [] },
      }, admin.userId);
      ids.push(Number(project.id));
      const goal = await saveRoadmapGoal(admin, { ...input, projectIds: [Number(project.id)] });
      ids.push(goal.id);
      await pool.query("INSERT INTO record_assignees(record_id,user_id,role) VALUES ($1,$2,'participant')", [goal.id, member.userId]);
      await expect(createRecord({ objectTypeKey: 'goal', title: tag, data: {} }, admin.userId))
        .rejects.toMatchObject({ status: 400 });
      await expect(cloneRecord(goal.id, admin.userId, admin)).rejects.toMatchObject({ status: 400 });
      await expect(moveRecord(project.id, 'goal', admin.userId)).rejects.toMatchObject({ status: 400 });
      await expect(moveRecord(goal.id, 'project', admin.userId)).rejects.toMatchObject({ status: 400 });
      for (const actor of [admin, member]) {
        await expect(updateRecord(goal.id, { title: 'В обход версии' }, actor.userId)).rejects.toMatchObject({ status: 403 });
      }
      expect(await getRecord(goal.id, { ...member, isStaff: false })).toBeNull();
      expect(await getRecord(goal.id, member)).toMatchObject({ rights: { edit: false, delete: false } });
      await expect(deleteRecord(goal.id, member)).rejects.toMatchObject({ status: 403 });

      const task = await createRecord({
        objectTypeKey: 'task', title: tag, projectId: project.id, data: {},
        assigneeIds: [admin.userId], dueAt: TEST_DUE_AT,
      }, admin.userId);
      ids.push(Number(task.id));
      expect((await readRoadmap(admin)).goals.find((g) => g.id === goal.id)?.percent).toBe(0);
      await setStatus(task.id, 'done', admin.userId);
      // У проекта со своей стадией закрытия одной задачи недостаточно.
      expect((await readRoadmap(admin)).goals.find((g) => g.id === goal.id)?.percent).toBe(0);
      // Проекты до введения стадий по-прежнему считаются по видимым задачам.
      await pool.query('UPDATE records SET status_id=NULL WHERE id=$1', [project.id]);
      expect((await readRoadmap(admin)).goals.find((g) => g.id === goal.id)?.percent).toBe(100);
      await setStatus(project.id, 'done', admin.userId);
      const own = await readRoadmap(admin);
      expect(own.goals.find((g) => g.id === goal.id)).toMatchObject({ canEdit: true, projectIds: [project.id], percent: 100 });
      const limited = await readRoadmap(member);
      expect(limited.projects.some((p) => p.id === project.id)).toBe(false);
      expect(limited.goals.find((g) => g.id === goal.id)).toMatchObject({ canEdit: false, projectIds: [], percent: null });
      await expect(saveRoadmapGoal(member, { ...input, state: 'achieved' }, { id: goal.id, revision: 1 }))
        .rejects.toMatchObject({ status: 403 });
      // Проект-дубль временно пропал из формы. Редактирование цели не должно отвязать его.
      const original = await createRecord({ objectTypeKey: 'project', title: 'Оригинал ' + tag, data: {} }, admin.userId);
      ids.push(Number(original.id));
      await pool.query("INSERT INTO record_links (from_id, to_id, kind) VALUES ($1, $2, 'duplicate')", [project.id, original.id]);
      try {
        expect((await readRoadmap(admin)).goals.find((g) => g.id === goal.id)?.projectIds).toEqual([]);
        await expect(saveRoadmapGoal(admin, { ...input, projectIds: [Number(project.id)] }, { id: goal.id, revision: 1 }))
          .rejects.toMatchObject({ status: 404 });
        await saveRoadmapGoal(admin, { ...input, projectIds: [], state: 'active' }, { id: goal.id, revision: 1 });
      } finally {
        await pool.query("DELETE FROM record_links WHERE from_id=$1 AND to_id=$2 AND kind='duplicate'", [project.id, original.id]);
      }
      expect((await readRoadmap(admin)).goals.find((g) => g.id === goal.id)?.projectIds).toEqual([Number(project.id)]);
      await expect(saveRoadmapGoal(admin, input, { id: goal.id, revision: 1 })).rejects.toMatchObject({ status: 409 });
      await deleteRecord(goal.id, admin);
      await restoreRecord(goal.id, admin);
      await expect(saveRoadmapGoal(admin, input, { id: goal.id, revision: 2 })).rejects.toMatchObject({ status: 409 });
      expect((await readRoadmap(admin)).projects.some((p) => p.id === project.id)).toBe(true);

      // Папка документов без досок, настроек проекта и целей в «Сроки и вехи» не попадает (GitLab #424).
      const folder = await createRecord({ objectTypeKey: 'project', title: '2020 ' + tag, data: {} }, admin.userId);
      const devOnly = await createRecord({ objectTypeKey: 'project', title: 'Разработка ' + tag, data: {} }, admin.userId);
      ids.push(Number(folder.id), Number(devOnly.id));
      await pool.query(
        'INSERT INTO project_code (project_id, account_id, project_kind) VALUES ($1, 1, \'internal\') ON CONFLICT (project_id) DO NOTHING',
        [devOnly.id],
      );
      const filtered = (await readRoadmap(admin)).projects.map((p) => p.id);
      expect(filtered).not.toContain(Number(folder.id));
      expect(filtered).toContain(Number(devOnly.id));
    } finally {
      await pool.query('DELETE FROM project_code WHERE account_id=1 AND project_id=ANY($1::bigint[])', [ids]);
      await pool.query('DELETE FROM record_assignees WHERE record_id=ANY($1::bigint[])', [ids]);
      await pool.query('DELETE FROM record_actions WHERE record_id=ANY($1::bigint[])', [ids]);
      await pool.query('DELETE FROM project_access WHERE project_id=ANY($1::bigint[])', [ids]);
      await pool.query('DELETE FROM records WHERE account_id=1 AND id=ANY($1::bigint[])', [ids]);
      await pool.query('DELETE FROM users WHERE account_id=1 AND id=$1', [member.userId]);
    }
  });
});
