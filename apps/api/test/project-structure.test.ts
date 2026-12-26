import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { contactGraph } from '../src/contacts.js';
import { createRecord, type Viewer } from '../src/records.js';
import { TEST_DUE_AT, testActorId } from './task-fixture.js';

/**
 * «Структура» проекта на живой базе (жучок №154): задачи ссылаются на проект
 * полем project_id, и схема писала «Нет связей», хотя задачи есть.
 */
const SLOW = { timeout: 60000 };
const MARK = `PRJSTRUCT${Date.now()}`;

let owner: Viewer;
let project = 0;
let task = 0;

beforeAll(async () => {
  const actor = await testActorId();
  owner = { userId: actor, role: 'owner', isStaff: true };
  project = Number((await createRecord({ objectTypeKey: 'project', title: `${MARK} проект`, data: {}, assigneeIds: [] }, actor)).id);
  task = Number((await createRecord({
    objectTypeKey: 'task', title: `${MARK} задача`, data: {}, projectId: project, assigneeIds: [actor], dueAt: TEST_DUE_AT,
  }, actor)).id);
}, 60000);

afterAll(async () => {
  await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [[task, project]]);
}, 60000);

describe('«Структура» проекта', () => {
  it('у проекта видны его задачи, у задачи — её проект', SLOW, async () => {
    const graph = await contactGraph(project, owner);
    expect(graph.nodes.find((n) => n.id === task)?.kind).toBe('child');
    expect(graph.edges).toContainEqual({ from: project, to: task, kind: 'project' });

    const fromTask = await contactGraph(task, owner);
    expect(fromTask.nodes.find((n) => n.id === project)?.kind).toBe('parent');
    expect(fromTask.edges).toContainEqual({ from: project, to: task, kind: 'project' });
  });
});
