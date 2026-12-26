import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import {
  createRecord,
  getRecord,
  listRecordActionsBefore,
  recordHistory,
  type Viewer,
} from '../src/records.js';
import { recordForActor } from '../src/records/read.js';
import { TEST_DUE_AT, testActorId } from './task-fixture.js';

/**
 * Реальный PostgreSQL тест на безопасность обогащения имён ссылок (GitLab #356):
 * если в истории/ленте задачи есть ссылка на закрытый (private) проект или
 * недоступную запись, владелец/администратор видит её название, а ограниченный
 * member / портальный client (isStaff=false) НЕ получает утечки её названия.
 */
const SLOW = { timeout: 60_000 };
const MARK = `FEEDRBAC-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

let ownerViewer: Viewer;
let memberViewer: Viewer;
let clientViewer: Viewer;
const createdUsers: number[] = [];
const createdRecords: number[] = [];

let secretProjectId = 0;
let taskId = 0;

beforeAll(async () => {
  const acc = await accountId();
  const ownerId = await testActorId();
  ownerViewer = { userId: ownerId, role: 'owner', isStaff: true };

  const memberId = Number((await pool.query<{ id: number }>(
    `INSERT INTO users (account_id, login, name, role, kind)
     VALUES ($1, $2, 'Restricted Member', 'member', 'staff')
     RETURNING id`,
    [acc, `${MARK}-member`],
  )).rows[0]!.id);
  createdUsers.push(memberId);
  memberViewer = { userId: memberId, role: 'member', isStaff: true };

  const clientId = Number((await pool.query<{ id: number }>(
    `INSERT INTO users (account_id, login, name, role, kind)
     VALUES ($1, $2, 'Portal Client', 'member', 'client')
     RETURNING id`,
    [acc, `${MARK}-client`],
  )).rows[0]!.id);
  createdUsers.push(clientId);
  clientViewer = { userId: clientId, role: 'member', isStaff: false };

  // Закрытый проект, видимый только владельцу (mode: 'private').
  const secretProject = (await createRecord(
    {
      objectTypeKey: 'project',
      title: `${MARK} Секретный проект`,
      projectVisibility: { mode: 'private', userIds: [] },
      data: {},
      assigneeIds: [],
    },
    ownerId,
  )) as { id: number };
  secretProjectId = Number(secretProject.id);
  createdRecords.push(secretProjectId);

  // Обычная задача, видимая и владельцу, и member, и client (они назначены исполнителями).
  const task = (await createRecord(
    {
      objectTypeKey: 'task',
      title: `${MARK} Общая задача`,
      data: {},
      assigneeIds: [ownerId, memberId, clientId],
      dueAt: TEST_DUE_AT,
    },
    ownerId,
  )) as { id: number };
  taskId = Number(task.id);
  createdRecords.push(taskId);

  // Историческое действие field_change, ссылающееся на закрытый проект (например, раньше задача была привязана к нему).
  await pool.query(
    `INSERT INTO record_actions (record_id, author_id, type, payload, is_hidden)
     VALUES ($1, $2, 'field_change', $3::jsonb, false)`,
    [
      taskId,
      ownerId,
      JSON.stringify({
        changes: [
          { key: 'projectId', label: 'Проект', old: secretProjectId, new: null },
        ],
      }),
    ],
  );
}, SLOW.timeout);

afterAll(async () => {
  if (createdRecords.length > 0) {
    await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [createdRecords]);
  }
  if (createdUsers.length > 0) {
    await pool.query('UPDATE domain_events SET actor_id = NULL WHERE actor_id = ANY($1::bigint[])', [createdUsers]);
    await pool.query('DELETE FROM users WHERE id = ANY($1::bigint[])', [createdUsers]);
  }
}, SLOW.timeout);

describe('feed & history reference-name enrichment RBAC (real Postgres, GitLab #356)', () => {
  it('владелец видит название закрытого проекта, а member и portal client — только исходный id без утечки title', SLOW, async () => {
    const secretTitle = `${MARK} Секретный проект`;

    // 1. Владелец (owner) видит название своего закрытого проекта во всех трёх точках чтения.
    const ownerCard = await getRecord(taskId, ownerViewer);
    expect(ownerCard).not.toBeNull();
    const ownerCardChange = (ownerCard.actions as Array<{ type: string; payload?: { changes?: Array<{ key: string; old: unknown }> } }>)
      .find((a) => a.type === 'field_change')?.payload?.changes?.[0];
    expect(ownerCardChange?.old).toBe(secretTitle);

    const ownerHist = await recordHistory(taskId, ownerViewer);
    expect(ownerHist.find((e) => e.kind === 'field')?.changes?.[0]?.old).toBe(secretTitle);

    const ownerBefore = await listRecordActionsBefore(taskId, Number.MAX_SAFE_INTEGER, 20, ownerViewer);
    const ownerBeforeChange = (ownerBefore.actions as Array<{ type: string; payload?: { changes?: Array<{ key: string; old: unknown }> } }>)
      .find((a) => a.type === 'field_change')?.payload?.changes?.[0];
    expect(ownerBeforeChange?.old).toBe(secretTitle);

    const ownerAfterMutation = await recordForActor(taskId, ownerViewer.userId);
    const ownerMutationChange = (ownerAfterMutation.actions as Array<{ type: string; payload?: { changes?: Array<{ key: string; old: unknown }> } }>)
      .find((a) => a.type === 'field_change')?.payload?.changes?.[0];
    expect(ownerMutationChange?.old).toBe(secretTitle);

    // 2. Ограниченный member НЕ должен увидеть название секретного проекта (остаётся raw ID).
    const memberCard = await getRecord(taskId, memberViewer);
    expect(memberCard).not.toBeNull();
    const memberCardChange = (memberCard.actions as Array<{ type: string; payload?: { changes?: Array<{ key: string; old: unknown }> } }>)
      .find((a) => a.type === 'field_change')?.payload?.changes?.[0];
    expect(memberCardChange?.old).toBe(secretProjectId);

    const memberHist = await recordHistory(taskId, memberViewer);
    expect(memberHist.find((e) => e.kind === 'field')?.changes?.[0]?.old).toBe(secretProjectId);

    const memberBefore = await listRecordActionsBefore(taskId, Number.MAX_SAFE_INTEGER, 20, memberViewer);
    const memberBeforeChange = (memberBefore.actions as Array<{ type: string; payload?: { changes?: Array<{ key: string; old: unknown }> } }>)
      .find((a) => a.type === 'field_change')?.payload?.changes?.[0];
    expect(memberBeforeChange?.old).toBe(secretProjectId);

    const memberAfterMutation = await recordForActor(taskId, memberViewer.userId);
    expect(memberAfterMutation).not.toBeNull();
    const memberMutationChange = (memberAfterMutation.actions as Array<{ type: string; payload?: { changes?: Array<{ key: string; old: unknown }> } }>)
      .find((a) => a.type === 'field_change')?.payload?.changes?.[0];
    expect(memberMutationChange?.old).toBe(secretProjectId);

    // 3. Портальный клиент (isStaff: false) также НЕ видит название секретного проекта.
    const clientCard = await getRecord(taskId, clientViewer);
    expect(clientCard).not.toBeNull();
    const clientCardChange = (clientCard.actions as Array<{ type: string; payload?: { changes?: Array<{ key: string; old: unknown }> } }>)
      .find((a) => a.type === 'field_change')?.payload?.changes?.[0];
    expect(clientCardChange?.old).toBe(secretProjectId);

    const clientHist = await recordHistory(taskId, clientViewer);
    expect(clientHist.find((e) => e.kind === 'field')?.changes?.[0]?.old).toBe(secretProjectId);

    const clientBefore = await listRecordActionsBefore(taskId, Number.MAX_SAFE_INTEGER, 20, clientViewer);
    const clientBeforeChange = (clientBefore.actions as Array<{ type: string; payload?: { changes?: Array<{ key: string; old: unknown }> } }>)
      .find((a) => a.type === 'field_change')?.payload?.changes?.[0];
    expect(clientBeforeChange?.old).toBe(secretProjectId);

    const clientAfterMutation = await recordForActor(taskId, clientViewer.userId);
    expect(clientAfterMutation).not.toBeNull();
    const clientMutationChange = (clientAfterMutation.actions as Array<{ type: string; payload?: { changes?: Array<{ key: string; old: unknown }> } }>)
      .find((a) => a.type === 'field_change')?.payload?.changes?.[0];
    expect(clientMutationChange?.old).toBe(secretProjectId);
  });
});
