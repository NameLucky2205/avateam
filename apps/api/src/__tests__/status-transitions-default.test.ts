// Графы переходов статусов по умолчанию для задач, договоров и обращений (#244)
// + неадминское чтение GET /api/object-types/:key/transitions без перекрытия admin CRUD.
import { existsSync, readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import express, { type ErrorRequestHandler } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bypassConnect, pool, runWithAccount } from '../db.js';
import { accountId } from '../metamodel.js';
import { createRecord, setStatus } from '../records.js';
import { adminRouter } from '../admin.js';
import { handleGetObjectTypeTransitions } from '../routes/bootstrap-routes.js';
import { requireRole } from '../auth/middleware.js';
import type { Role } from '../auth/sessions.js';
import { testActorId } from '../../test/task-fixture.js';

const SLOW = { timeout: 60000 };
const MARK = `tr244-${Date.now()}`;
const MIGRATION_0360_URL = new URL('../../../../packages/db/migrations/0360_default_status_transitions.sql', import.meta.url);
const HAS_MIGRATION_0360 = existsSync(MIGRATION_0360_URL);
const MIGRATION_0360 = HAS_MIGRATION_0360 ? readFileSync(MIGRATION_0360_URL, 'utf8') : '';

const createdRecords: number[] = [];
let actorId = 0;
let acc = 0;

async function makeRecord(objectTypeKey: 'task' | 'contract' | 'ticket', title: string): Promise<number> {
  const row = await createRecord({
    objectTypeKey,
    title: `${MARK} ${title}`,
    data: {},
    assigneeIds: [actorId],
    ...(objectTypeKey === 'task' ? { dueAt: '2099-12-31' } : {}),
  }, actorId);
  const id = Number(row.id);
  createdRecords.push(id);
  return id;
}

beforeAll(async () => {
  actorId = await testActorId();
  acc = await accountId();
}, 60000);

afterAll(async () => {
  if (createdRecords.length) {
    await pool.query('DELETE FROM record_actions WHERE record_id = ANY($1::bigint[])', [createdRecords]);
    await pool.query('DELETE FROM record_assignees WHERE record_id = ANY($1::bigint[])', [createdRecords]);
    await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [createdRecords]);
  }
}, 60000);

describe('Графы переходов по умолчанию (#244)', () => {
  it('в БД заведены дефолтные переходы для task, contract, ticket и deal', SLOW, async () => {
    const rows = (await pool.query<{ key: string; count: string }>(
      `SELECT ot.key, count(st.id)::text AS count
         FROM object_types ot
         LEFT JOIN status_transitions st ON st.status_set_id = ot.status_set_id
        WHERE ot.account_id = $1 AND ot.key IN ('task', 'deal', 'contract', 'ticket')
        GROUP BY ot.key
        ORDER BY ot.key`,
      [acc],
    )).rows;
    const byKey = Object.fromEntries(rows.map((r) => [r.key, Number(r.count)]));
    expect(byKey.contract).toBeGreaterThanOrEqual(23);
    expect(byKey.deal).toBeGreaterThanOrEqual(10);
    expect(byKey.task).toBeGreaterThanOrEqual(17);
    expect(byKey.ticket).toBeGreaterThanOrEqual(14);
  });

  it('contract: запрещает draft -> finished и draft -> expired, разрешает жизненный цикл и доработки', SLOW, async () => {
    const id = await makeRecord('contract', 'договор');

    await expect(setStatus(id, 'finished', actorId, { role: 'owner' }))
      .rejects.toMatchObject({ status: 400, message: expect.stringMatching(/недоступен по процессу/i) });
    await expect(setStatus(id, 'expired', actorId, { role: 'owner' }))
      .rejects.toMatchObject({ status: 400, message: expect.stringMatching(/недоступен по процессу/i) });

    // Полный цикл с возвратами и переактивацией.
    for (const next of ['creating', 'draft', 'signing', 'tzi', 'uc', 'active', 'expired', 'finished', 'active', 'signing', 'creating', 'active']) {
      const updated = await setStatus(id, next, actorId, { role: 'owner', silent: true });
      expect(updated.statusKey).toBe(next);
    }
  });

  it('ticket: запрещает new -> closed и closed -> waiting/resolved, разрешает рабочий цикл и переоткрытие', SLOW, async () => {
    const id = await makeRecord('ticket', 'обращение');

    await expect(setStatus(id, 'closed', actorId, { role: 'owner' }))
      .rejects.toMatchObject({ status: 400, message: expect.stringMatching(/недоступен по процессу/i) });

    for (const next of ['in_progress', 'waiting', 'in_progress', 'resolved', 'closed']) {
      const updated = await setStatus(id, next, actorId, { role: 'owner', silent: true });
      expect(updated.statusKey).toBe(next);
    }

    await expect(setStatus(id, 'waiting', actorId, { role: 'owner' }))
      .rejects.toMatchObject({ status: 400 });
    await expect(setStatus(id, 'resolved', actorId, { role: 'owner' }))
      .rejects.toMatchObject({ status: 400 });

    // Переоткрытие в работу и обратно в закрыто работает.
    expect((await setStatus(id, 'in_progress', actorId, { role: 'owner', silent: true })).statusKey).toBe('in_progress');
    expect((await setStatus(id, 'closed', actorId, { role: 'owner', silent: true })).statusKey).toBe('closed');
    expect((await setStatus(id, 'new', actorId, { role: 'owner', silent: true })).statusKey).toBe('new');

    // Служебный переход (спам / слияние) по-прежнему идёт мимо графа.
    expect((await setStatus(id, 'closed', actorId, { system: true, silent: true })).statusKey).toBe('closed');
  });

  it('task: запрещает done -> cancelled и cancelled -> done/review, разрешает рабочие переходы', SLOW, async () => {
    const id = await makeRecord('task', 'задача');

    expect((await setStatus(id, 'in_progress', actorId, { role: 'owner', silent: true })).statusKey).toBe('in_progress');
    expect((await setStatus(id, 'review', actorId, { role: 'owner', silent: true })).statusKey).toBe('review');
    expect((await setStatus(id, 'done', actorId, { role: 'owner', silent: true })).statusKey).toBe('done');

    await expect(setStatus(id, 'cancelled', actorId, { role: 'owner' }))
      .rejects.toMatchObject({ status: 400, message: expect.stringMatching(/недоступен по процессу/i) });

    // Возврат из done разрешён (в in_progress/new/review), отмена из in_progress разрешена.
    expect((await setStatus(id, 'in_progress', actorId, { role: 'owner', silent: true, skipReturnReason: true })).statusKey).toBe('in_progress');
    expect((await setStatus(id, 'cancelled', actorId, { role: 'owner', silent: true })).statusKey).toBe('cancelled');

    await expect(setStatus(id, 'done', actorId, { role: 'owner' }))
      .rejects.toMatchObject({ status: 400 });
    await expect(setStatus(id, 'review', actorId, { role: 'owner' }))
      .rejects.toMatchObject({ status: 400 });

    // Восстановление из отменённых в new / in_progress разрешено.
    expect((await setStatus(id, 'new', actorId, { role: 'owner', silent: true, skipReturnReason: true })).statusKey).toBe('new');
    expect((await setStatus(id, 'done', actorId, { role: 'owner', silent: true })).statusKey).toBe('done');
  });

  it.runIf(HAS_MIGRATION_0360)('миграция 0360 идемпотентна и строго пропускает наборы с уже настроенным графом', SLOW, async () => {
    const c = await bypassConnect();
    try {
      await c.query('BEGIN');
      const customAcc = Number((await c.query(
        `INSERT INTO accounts (name) VALUES ($1) RETURNING id`, [`${MARK}-acc`],
      )).rows[0].id);

      const mkSet = async (name: string, keys: string[]): Promise<{ setId: number; ids: Record<string, number> }> => {
        const setId = Number((await c.query(
          `INSERT INTO status_sets (account_id, name) VALUES ($1, $2) RETURNING id`, [customAcc, name],
        )).rows[0].id);
        const ids: Record<string, number> = {};
        for (const [pos, key] of keys.entries()) {
          ids[key] = Number((await c.query(
            `INSERT INTO statuses (status_set_id, key, name, position) VALUES ($1, $2, $2, $3) RETURNING id`,
            [setId, key, pos],
          )).rows[0].id);
        }
        return { setId, ids };
      };

      const taskSet = await mkSet('T', ['new', 'in_progress', 'review', 'done', 'cancelled']);
      const contractSet = await mkSet('C', ['draft', 'creating', 'signing', 'tzi', 'uc', 'active', 'expired', 'finished']);
      const ticketSet = await mkSet('K', ['new', 'in_progress', 'waiting', 'resolved', 'closed']);

      await c.query(
        `INSERT INTO object_types (account_id, key, name, base, status_set_id) VALUES
         ($1, 'task', 'Задача', 'task', $2),
         ($1, 'contract', 'Договор', 'task', $3),
         ($1, 'ticket', 'Обращение', 'task', $4)`,
        [customAcc, taskSet.setId, contractSet.setId, ticketSet.setId],
      );

      // У task уже есть 1 кастомный переход — миграция обязана его не трогать!
      await c.query(
        `INSERT INTO status_transitions (status_set_id, from_status_id, to_status_id) VALUES ($1, $2, $3)`,
        [taskSet.setId, taskSet.ids.new, taskSet.ids.done],
      );

      await c.query(MIGRATION_0360);
      await c.query(MIGRATION_0360); // повторный прогон идемпотентен

      const countOf = async (sid: number): Promise<number> =>
        Number((await c.query(`SELECT count(*)::int AS n FROM status_transitions WHERE status_set_id = $1`, [sid])).rows[0].n);

      expect(await countOf(taskSet.setId)).toBe(1);
      expect(await countOf(contractSet.setId)).toBe(23);
      expect(await countOf(ticketSet.setId)).toBe(14);
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });
});

describe('HTTP GET /api/object-types/:key/transitions (non-admin) + admin CRUD', () => {
  let server: Server;
  let base = '';
  let currentRole: Role = 'member';

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.auth = {
        sessionId: 1,
        accountId: acc,
        userId: actorId,
        login: 'tester',
        name: 'Tester',
        role: currentRole,
        isStaff: true,
        permissionRoleId: null,
        permissionRoleKey: null,
        permissionRoleName: null,
      };
      runWithAccount(acc, () => next());
    });
    // Точный порядок монтирования, как в server.ts: GET до adminRouter.
    app.get('/api/object-types/:key/transitions', (req, res, next) => {
      handleGetObjectTypeTransitions(req, res).catch(next);
    });
    app.use('/api', requireRole('owner', 'admin'), adminRouter);
    const errors: ErrorRequestHandler = (err, _req, res, _next) => {
      res.status(err.status ?? 500).json({ error: err.message });
    };
    app.use(errors);
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', resolve);
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('no port');
    base = `http://127.0.0.1:${addr.port}`;
  }, 60000);

  afterAll(async () => {
    if (!server) return;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('member читает граф, не имеет доступа к POST; admin CRUD работает без перекрытия', SLOW, async () => {
    currentRole = 'member';
    const readRes = await fetch(`${base}/api/object-types/contract/transitions`);
    expect(readRes.status).toBe(200);
    const readBody = await readRes.json() as {
      hasGraph: boolean;
      transitions: Array<{
        id: number;
        fromStatusKey: string | null;
        toStatusKey: string;
        requireComment: boolean;
        allowedRoles: string[] | null;
        allowed: boolean;
      }>;
    };
    expect(readBody.hasGraph).toBe(true);
    expect(readBody.transitions.length).toBeGreaterThanOrEqual(23);
    expect(readBody.transitions.some((t) => t.fromStatusKey === 'draft' && t.toStatusKey === 'active' && t.allowed)).toBe(true);
    expect(readBody.transitions.some((t) => t.fromStatusKey === 'draft' && t.toStatusKey === 'finished')).toBe(false);

    // member не может создавать переход (POST уходит в adminRouter с requireRole).
    const forbiddenPost = await fetch(`${base}/api/object-types/contract/transitions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fromKey: 'draft', toKey: 'finished' }),
    });
    expect(forbiddenPost.status).toBe(403);

    // admin создаёт переход с ограничением ролей, правит PATCH, проверяет разметку allowed, затем удаляет DELETE.
    currentRole = 'admin';
    let createdId: number | null = null;
    try {
      const postRes = await fetch(`${base}/api/object-types/contract/transitions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ fromKey: 'draft', toKey: 'finished', requireComment: true, allowedRoles: ['owner', 'admin'] }),
      });
      expect(postRes.status).toBe(201);
      const postBody = await postRes.json() as { id: number; created: boolean };
      createdId = Number(postBody.id);
      expect(createdId).toBeGreaterThan(0);

      // member видит этот переход с allowed: false
      currentRole = 'member';
      const asMember = await (await fetch(`${base}/api/object-types/contract/transitions`)).json() as typeof readBody;
      const memberRule = asMember.transitions.find((t) => t.id === createdId);
      expect(memberRule).toMatchObject({
        fromStatusKey: 'draft',
        toStatusKey: 'finished',
        requireComment: true,
        allowedRoles: ['owner', 'admin'],
        allowed: false,
      });

      // admin видит allowed: true и обновляет requireComment через PATCH
      currentRole = 'admin';
      const asAdmin = await (await fetch(`${base}/api/object-types/contract/transitions`)).json() as typeof readBody;
      expect(asAdmin.transitions.find((t) => t.id === createdId)?.allowed).toBe(true);

      const patchRes = await fetch(`${base}/api/transitions/${createdId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ requireComment: false }),
      });
      expect(patchRes.status).toBe(200);
      const afterPatch = await (await fetch(`${base}/api/object-types/contract/transitions`)).json() as typeof readBody;
      expect(afterPatch.transitions.find((t) => t.id === createdId)?.requireComment).toBe(false);

      const delRes = await fetch(`${base}/api/transitions/${createdId}`, { method: 'DELETE' });
      expect(delRes.status).toBe(200);
      createdId = null;
    } finally {
      if (createdId != null) {
        await pool.query('DELETE FROM status_transitions WHERE id = $1', [createdId]);
      }
    }
  });
});
