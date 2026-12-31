// Интеграционный тест сохранения связи поставок и обещаний с архивным или скрытым релизом (#780)
// на реальной PostgreSQL: архивация/восстановление доски релиза и ограничение/возврат доступа к продукту.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool, runWithAccount } from '../db.js';
import { createRecord, type Viewer } from '../records.js';
import { createBoard, deleteBoard } from './boards.js';
import {
  createCustomerDelivery,
  createCustomerPromise,
  listCustomerDeliveries,
  listCustomerPromises,
  updateCustomerDelivery,
  updateCustomerPromise,
} from './deliveries.js';
import { saveRelease } from './product-release-actions.js';
import { saveProjectCode } from './project-code.js';

const SLOW = { timeout: 60_000 };
const run = <T>(fn: () => Promise<T>): Promise<T> => runWithAccount(1, fn);

describe('dev/deliveries (#780) на реальной PostgreSQL', () => {
  const tag = `del-780-${Date.now()}`;
  const users: number[] = [];
  const projects: number[] = [];
  const deliveries: number[] = [];
  const promises: number[] = [];
  let owner: Viewer;
  let editor: Viewer;
  let productId: number;
  let extProjectId: number;
  let releaseBoardId: number;
  let releaseId: number;

  const due = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);

  beforeAll(() => run(async () => {
    const boss = (await pool.query<{ id: string }>(
      `SELECT id FROM users WHERE account_id = 1 AND role = 'owner' AND status = 'active' ORDER BY id LIMIT 1`,
    )).rows[0]!;
    owner = { userId: Number(boss.id), role: 'owner', isStaff: true };

    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO users (account_id, login, name, role, status, kind)
       VALUES (1, $1, 'Редактор', 'member', 'active', 'staff') RETURNING id`,
      [`${tag}-editor`],
    );
    const editorId = Number(rows[0]!.id);
    users.push(editorId);
    editor = { userId: editorId, role: 'member', isStaff: true };

    productId = Number((await createRecord(
      { objectTypeKey: 'project', title: `Продукт 780 ${tag}`, data: {}, assigneeIds: [owner.userId] },
      owner.userId,
    )).id);
    extProjectId = Number((await createRecord(
      { objectTypeKey: 'project', title: `Внешний 780 ${tag}`, data: {}, assigneeIds: [owner.userId, editor.userId] },
      owner.userId,
    )).id);
    projects.push(productId, extProjectId);

    for (const pid of [productId, extProjectId]) {
      await pool.query(
        `INSERT INTO project_access (project_id, account_id, owner_id, mode) VALUES ($1, 1, $2, 'selected')
         ON CONFLICT (project_id) DO UPDATE SET mode = 'selected'`,
        [pid, owner.userId],
      );
      await pool.query(
        `INSERT INTO project_access_users (project_id, user_id, account_id) VALUES ($1, $2, 1) ON CONFLICT DO NOTHING`,
        [pid, editor.userId],
      );
    }

    await saveProjectCode(productId, { kind: 'internal', isProductRoot: true, codeMode: null, externalUrl: '', repoIds: [] }, owner);
    await saveProjectCode(extProjectId, { kind: 'external', parentId: productId, codeMode: null, externalUrl: '', repoIds: [] }, owner);

    const board = await createBoard({ name: `Релиз 780 ${tag}`, kind: 'milestones', projectId: productId }, owner.userId, owner);
    releaseBoardId = board.id;
    const head = await saveRelease(releaseBoardId, { version: '7.8.0', endsOn: due }, owner);
    releaseId = head.id;
  }), SLOW.timeout);

  afterAll(() => run(async () => {
    if (deliveries.length) {
      await pool.query('DELETE FROM dev_customer_deliveries WHERE account_id = 1 AND id = ANY($1::bigint[])', [deliveries]);
    }
    if (promises.length) {
      await pool.query('DELETE FROM dev_customer_promises WHERE account_id = 1 AND id = ANY($1::bigint[])', [promises]);
    }
    await pool.query('DELETE FROM dev_releases WHERE board_id IN (SELECT id FROM boards WHERE project_id = ANY($1::bigint[]))', [projects]);
    await pool.query('DELETE FROM boards WHERE project_id = ANY($1::bigint[])', [projects]);
    await pool.query('UPDATE project_code SET parent_project_id = NULL WHERE project_id = ANY($1::bigint[])', [projects]);
    await pool.query('DELETE FROM project_access WHERE project_id = ANY($1::bigint[])', [projects]);
    await pool.query('DELETE FROM record_assignees WHERE record_id = ANY($1::bigint[])', [projects]);
    await pool.query('DELETE FROM record_actions WHERE record_id = ANY($1::bigint[])', [projects]);
    await pool.query('DELETE FROM records WHERE account_id = 1 AND id = ANY($1::bigint[])', [projects]);
    if (users.length) {
      await pool.query('DELETE FROM outbox WHERE event_id IN (SELECT id FROM domain_events WHERE actor_id = ANY($1::bigint[]))', [users]);
      await pool.query('DELETE FROM domain_events WHERE actor_id = ANY($1::bigint[])', [users]);
      await pool.query('DELETE FROM users WHERE id = ANY($1::bigint[])', [users]);
    }
  }), SLOW.timeout);

  it('сохраняет связь поставки и обещания при архивации доски релиза и при скрытии продукта от редактора', () => run(async () => {
    const del = await createCustomerDelivery({
      projectId: extProjectId,
      releaseId,
      versionLabel: '7.8.0',
      instructions: 'Исходная инструкция',
      autoFillFromRelease: false,
    }, owner);
    deliveries.push(del.id);

    const prom = await createCustomerPromise({
      projectId: extProjectId,
      releaseId,
      title: 'Выпустить 7.8.0',
      promisedDate: due,
      notes: 'Исходная заметка',
    }, owner);
    promises.push(prom.id);

    // Сценарий 1: архивируем доску релиза R, редактируем поставку (без releaseId и с releaseId: null) и обещание.
    await deleteBoard(releaseBoardId, owner);

    const listedArchivedDel = await listCustomerDeliveries(owner, { projectId: extProjectId });
    expect(listedArchivedDel.items.find((d) => d.id === del.id)).toMatchObject({
      releaseId: null,
      release: null,
      releaseHidden: true,
    });
    const listedArchivedProm = await listCustomerPromises(owner, { projectId: extProjectId });
    expect(listedArchivedProm.items.find((p) => p.id === prom.id)).toMatchObject({
      releaseId: null,
      release: null,
      releaseHidden: true,
    });

    await updateCustomerDelivery(del.id, { instructions: 'После архивации' }, owner);
    await updateCustomerDelivery(del.id, { releaseId: null, instructions: 'Даже с null' }, owner);
    await updateCustomerPromise(prom.id, { notes: 'После архивации' }, owner);
    await updateCustomerPromise(prom.id, { releaseId: null, notes: 'Даже с null' }, owner);

    // Восстанавливаем доску из архива — связь с релизом R полностью сохранена!
    await pool.query('UPDATE boards SET archived_at = NULL WHERE id = $1', [releaseBoardId]);

    const afterRestoreDel = await listCustomerDeliveries(owner, { releaseId });
    expect(afterRestoreDel.items.find((d) => d.id === del.id)).toMatchObject({
      releaseId,
      releaseHidden: false,
      instructions: 'Даже с null',
    });
    const afterRestoreProm = await listCustomerPromises(owner, { releaseId });
    expect(afterRestoreProm.items.find((p) => p.id === prom.id)).toMatchObject({
      releaseId,
      releaseHidden: false,
      notes: 'Даже с null',
    });

    // Сценарий 2: забираем у editor доступ к продукту productId, оставляя доступ к extProjectId.
    await pool.query(
      `DELETE FROM project_access_users WHERE project_id = $1 AND user_id = $2`,
      [productId, editor.userId],
    );

    const editorDel = await updateCustomerDelivery(del.id, { releaseId: null, instructions: 'Правка редактора без доступа к продукту' }, editor);
    expect(editorDel.releaseId).toBeNull();
    expect(editorDel.releaseHidden).toBe(true);

    const editorProm = await updateCustomerPromise(prom.id, { releaseId: null, notes: 'Заметка редактора без доступа к продукту' }, editor);
    expect(editorProm.releaseId).toBeNull();
    expect(editorProm.releaseHidden).toBe(true);

    // Возвращаем доступ — связь с релизом R по-прежнему на месте.
    await pool.query(
      `INSERT INTO project_access_users (project_id, user_id, account_id) VALUES ($1, $2, 1) ON CONFLICT DO NOTHING`,
      [productId, editor.userId],
    );

    const restoredDel = await listCustomerDeliveries(editor, { releaseId });
    expect(restoredDel.items.find((d) => d.id === del.id)).toMatchObject({
      releaseId,
      instructions: 'Правка редактора без доступа к продукту',
    });
    const restoredProm = await listCustomerPromises(editor, { releaseId });
    expect(restoredProm.items.find((p) => p.id === prom.id)).toMatchObject({
      releaseId,
      notes: 'Заметка редактора без доступа к продукту',
    });
  }), SLOW.timeout);
});
