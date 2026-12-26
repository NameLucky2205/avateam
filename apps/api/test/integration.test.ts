import { afterAll, describe, expect, it } from 'vitest';

import { pool } from '../src/db.js';
import { createRecord, getRecord, setStatus, updateRecord } from '../src/records.js';
import { ingestInbound } from '../src/channels/inbound.js';
import { createTestTask, testActorId } from './task-fixture.js';

/**
 * Integration tests against the LIVE (already migrated + seeded) dev Postgres.
 *
 * Все строки помечаются уникальным маркером прогона, чтобы cleanup в afterAll
 * был точечным и тесты можно было гонять многократно на общей БД.
 */
const MARK = `IT-${Date.now()}`;
const HANDLE = `${MARK}-h`;

// Минимальные формы возвращаемых строк — ровно то, что проверяют тесты.
interface RecordAction {
  type: string;
  text: string | null;
  direction: 'in' | 'out' | null;
  channel: string | null;
}

interface RecordRow {
  id: number;
  statusKey: string | null;
  data: Record<string, unknown> | null;
  title: string;
  actions: RecordAction[];
  assignees: unknown[];
}

describe('API integration (live Postgres)', () => {
  it('domain: createRecord(task) returns an id with initial status, getRecord finds it', async () => {
    const created = (await createTestTask(`${MARK}-t1`)) as RecordRow;

    expect(typeof created.id).toBe('number');
    expect(created.statusKey).toBe('new');

    const fetched = (await getRecord(created.id)) as RecordRow | null;
    expect(fetched).not.toBeNull();
    expect(fetched?.id).toBe(created.id);
    expect(fetched?.title).toBe(`${MARK}-t1`);
  });

  it('field update: updateRecord merges data, getRecord reflects the change', async () => {
    const created = (await createTestTask(`${MARK}-t2`)) as RecordRow;

    // Правка задачи требует актора: assertCanEditTask отвергает анонимную правку.
    await updateRecord(created.id, { data: { priority: 'high' } }, await testActorId());

    const fetched = (await getRecord(created.id)) as RecordRow | null;
    expect(fetched?.data?.priority).toBe('high');
  });

  it('transition enforcement: blocked move rejects, allowed move resolves', async () => {
    const deal = (await createRecord(
      { objectTypeKey: 'deal', title: `${MARK}-deal`, data: {}, assigneeIds: [] },
      null
    )) as RecordRow;

    // new -> won НЕ разрешён графом переходов воронки продаж.
    await expect(setStatus(deal.id, 'won', null)).rejects.toThrow();

    // new -> processing разрешён.
    const moved = (await setStatus(deal.id, 'processing', null)) as RecordRow;
    expect(moved.statusKey).toBe('processing');
  });

  it('inbound ingest + dedup: second message reuses the same open task', async () => {
    const first = await ingestInbound({
      channel: 'telegram',
      externalId: `${MARK}-m1`,
      from: { name: 'IT User', handle: HANDLE },
      text: 'hello',
    });

    expect(first.created).toBe(true);
    expect(typeof first.contactId).toBe('number');
    expect(typeof first.recordId).toBe('number');

    // Тот же handle, другой externalId -> переиспользуем открытую задачу.
    const second = await ingestInbound({
      channel: 'telegram',
      externalId: `${MARK}-m2`,
      from: { name: 'IT User', handle: HANDLE },
      text: 'second message',
    });

    expect(second.created).toBe(false);
    expect(second.recordId).toBe(first.recordId);

    const task = (await getRecord(first.recordId)) as RecordRow | null;
    expect(task).not.toBeNull();
    const inbound = (task?.actions ?? []).filter(
      (a) => a.direction === 'in' && a.channel === 'telegram'
    );
    expect(inbound.length).toBeGreaterThanOrEqual(2);
  });
});

afterAll(async () => {
  // Cleanup помеченных строк. Порядок важен: сначала дети/действия, затем записи,
  // и только потом контакты (counterparty_id не каскадит). Любые сбои глушим,
  // чтобы падение очистки не роняло сам прогон.
  try {
    // Задачи, созданные напрямую через createRecord (title начинается с MARK).
    await pool.query(`DELETE FROM records WHERE title LIKE $1 || '%'`, [MARK]);
  } catch {
    /* ignore cleanup failure */
  }

  try {
    // Inbound-задача (counterparty_id -> контакт) удаляется ДО контакта, т.к. у
    // counterparty_id нет ON DELETE CASCADE. record_actions каскадят с records.
    await pool.query(
      `DELETE FROM records
        WHERE (counterparty_id IS NOT NULL OR contact_id IS NOT NULL)
          AND (title LIKE '%' || $1 || '%' OR data->>'externalId' LIKE $1 || '%')`,
      [MARK]
    );
  } catch {
    /* ignore cleanup failure */
  }

  try {
    // Контакт inbound-прогона (по handle); удаляется последним.
    await pool.query(`DELETE FROM records WHERE data->>'handle' = $1`, [HANDLE]);
  } catch {
    /* ignore cleanup failure */
  }

  try {
    // Подстраховка: любые оставшиеся помеченные записи.
    await pool.query(`DELETE FROM records WHERE title LIKE '%' || $1 || '%'`, [MARK]);
  } catch {
    /* ignore cleanup failure */
  }

  await pool.end();
});
