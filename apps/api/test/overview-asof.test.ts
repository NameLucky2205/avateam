import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { getOverview, type OverviewPeriod } from '../src/overview.js';
import type { Viewer } from '../src/records.js';

/**
 * «Было» в плитках Обзора — состояние на момент сравнения (GitLab #47).
 *
 * Прошлое считалось по ТЕКУЩИМ исполнителям, срокам и суммам: задачу,
 * переданную вчера Петру, Сергей на прошлой неделе «не имел», сдвинутый срок
 * вычёркивал прошлую просрочку, исправленная сумма меняла пайплайн месяц
 * назад. Значения на момент восстанавливаются по ленте — как статус.
 *
 * Свои пользователи без других записей: числа плиток у них точные.
 */
const MARK = `OVASOF${Date.now()}`;
const SLOW = { timeout: 60000 };
const DAY = 24 * 60 * 60 * 1000;
const ago = (days: number): string => new Date(Date.now() - days * DAY).toISOString();
const ahead = (days: number): string => new Date(Date.now() + days * DAY).toISOString();

let sergey = 0;
let petr = 0;
const users: number[] = [];

async function user(name: string, timezone: string | null = null): Promise<number> {
  const id = (await pool.query(
    `INSERT INTO users (account_id, login, name, role, timezone) VALUES ($1,$2,$3,'admin',$4) RETURNING id`,
    [await accountId(), `${MARK}${name}`, name, timezone]
  )).rows[0].id as number;
  users.push(id);
  return id;
}

async function record(typeKey: 'task' | 'deal', opts: {
  author: number; dueAt?: string; data?: Record<string, unknown>; withStatus?: boolean; createdAt?: string; activeStatus?: boolean;
}): Promise<number> {
  const active = opts.activeStatus ?? true;
  return (await pool.query(
    `INSERT INTO records (account_id, object_type_id, title, author_id, data, due_at, created_at, status_id)
     SELECT $1, ot.id, $2, $3, $4::jsonb, $5, $6,
            CASE WHEN $7 THEN (SELECT s.id FROM statuses s
                                WHERE s.status_set_id = ot.status_set_id AND COALESCE(s.active, true) = $9
                                ORDER BY s.position, s.id LIMIT 1) END
       FROM object_types ot WHERE ot.account_id = $1 AND ot.key = $8
     RETURNING id`,
    [await accountId(), `${MARK} ${typeKey}`, opts.author, JSON.stringify(opts.data ?? {}),
     opts.dueAt ?? null, opts.createdAt ?? ago(30), opts.withStatus ?? false, typeKey, active]
  )).rows[0].id as number;
}

async function action(recordId: number, type: string, payload: object, at: string): Promise<void> {
  await pool.query(
    `INSERT INTO record_actions (record_id, author_id, type, payload, created_at) VALUES ($1,$2,$3,$4::jsonb,$5)`,
    [recordId, sergey, type, JSON.stringify(payload), at]
  );
}

const viewerOf = (id: number): Viewer => ({ userId: id, role: 'admin', isStaff: true });
const kpi = async (id: number, key: string, period: OverviewPeriod = 'week', now?: Date) =>
  (await getOverview(viewerOf(id), { period, scope: 'mine', taskScope: 'mine', ...(now ? { now } : {}) })).kpis.find((k) => k.key === key);

beforeAll(async () => {
  sergey = await user('Сергей');
  petr = await user('Пётр');

  // Задача R: месяц у Сергея, вчера передана Петру.
  const handed = await record('task', { author: sergey, dueAt: ahead(10) });
  await pool.query(`INSERT INTO record_assignees (record_id, user_id, role) VALUES ($1,$2,'assignee')`, [handed, petr]);
  await action(handed, 'system', { kind: 'assignee', action: 'removed', userId: sergey, role: 'assignee' }, ago(1));
  await action(handed, 'system', { kind: 'assignee', action: 'added', userId: petr, role: 'assignee' }, ago(1));

  // Задача C: у Сергея; срок был 10 дней назад (просрочка), вчера сдвинут вперёд.
  const moved = await record('task', { author: sergey, dueAt: ahead(5) });
  await pool.query(`INSERT INTO record_assignees (record_id, user_id, role) VALUES ($1,$2,'assignee')`, [moved, sergey]);
  await action(moved, 'field_change', { changes: [{ key: 'dueAt', label: 'Срок', old: ago(10), new: ahead(5) }] }, ago(1));

  // Сделка: сумма вчера исправлена с 40 на 100.
  await record('deal', { author: sergey, data: { amount: 100 }, withStatus: true }).then((deal) =>
    action(deal, 'field_change', { changes: [{ key: 'amount', label: 'Сумма', old: 40, new: 100 }] }, ago(1)));
}, 60000);

afterAll(async () => {
  await pool.query(`DELETE FROM records WHERE title LIKE $1 || '%'`, [MARK]);
  if (users.length) await pool.query('UPDATE domain_events SET actor_id = NULL WHERE actor_id = ANY($1::bigint[])', [users]);
  if (users.length) await pool.query('DELETE FROM users WHERE id = ANY($1::bigint[])', [users]);
  await pool.end();
}, 60000);

describe('Обзор: «было» на момент сравнения', () => {
  it('переданная задача на прошлой неделе остаётся у прежнего исполнителя', SLOW, async () => {
    expect(await kpi(sergey, 'openTasks')).toMatchObject({ value: 1, prevValue: 2 });
    expect(await kpi(petr, 'openTasks')).toMatchObject({ value: 1, prevValue: 0 });
  });

  it('сдвинутый срок не стирает прошлую просрочку', SLOW, async () => {
    expect(await kpi(sergey, 'overdue')).toMatchObject({ value: 0, prevValue: 1 });
  });

  it('пайплайн неделю назад — со старой суммой сделки', SLOW, async () => {
    expect(await kpi(sergey, 'pipeline')).toMatchObject({ value: 100, prevValue: 40 });
  });

  it('открытая сделка и задача, созданные вчера днём, попадают в «к вчера» утром следующего дня (GitLab #47)', SLOW, async () => {
    // Моделируем ретест 20.10.2026 07:39 в часовом поясе UTC+9:
    // - сделка #60847 (12 000 ₽) создана вчера днём (19.10 14:00) и не менялась;
    // - вторая сделка создана 10 дней назад (10.10) с суммой 5 000 ₽, сегодня утром поднята до 9 000 ₽;
    // - третья сделка создана 100 дней назад (12.07) с суммой 3 000 ₽, сегодня утром закрыта;
    // - задача создана вчера днём (19.10 11:00) со сроком вчера (19.10 23:59).
    const qaUser = await user('Регресс47', 'Asia/Yakutsk');
    const now = new Date('2026-10-20T07:39:00+09:00');

    // Неизменная сделка вчера днём — 12 000 ₽
    await record('deal', {
      author: qaUser, data: { amount: 12_000 }, withStatus: true,
      createdAt: '2026-10-19T14:00:00+09:00',
    });
    // Сделка 10 дней назад: было 5 000 ₽, сегодня утром исправлена на 9 000 ₽
    const edited = await record('deal', {
      author: qaUser, data: { amount: 9_000 }, withStatus: true,
      createdAt: '2026-10-10T12:00:00+09:00',
    });
    await action(edited, 'field_change', {
      changes: [{ key: 'amount', label: 'Сумма', old: 5_000, new: 9_000 }],
    }, '2026-10-20T06:00:00+09:00');
    // Сделка 100 дней назад: 3 000 ₽, закрыта сегодня утром
    const closed = await record('deal', {
      author: qaUser, data: { amount: 3_000 }, withStatus: true, activeStatus: false,
      createdAt: '2026-07-12T12:00:00+09:00',
    });
    await action(closed, 'status_change', {}, '2026-10-20T06:30:00+09:00');

    // Задача, созданная вчера днём со сроком вчера (сегодня она уже просрочена, а вчера была «Срок сегодня»)
    const dueYesterday = await record('task', {
      author: qaUser, dueAt: '2026-10-19T23:59:00+09:00', withStatus: true,
      createdAt: '2026-10-19T11:00:00+09:00',
    });
    await pool.query(`INSERT INTO record_assignees (record_id, user_id, role) VALUES ($1,$2,'assignee')`, [dueYesterday, qaUser]);

    // «Сегодня» (к вчера, конец 19.10): все 3 сделки были открыты (12 000 + 5 000 + 3 000 = 20 000), сейчас 12 000 + 9 000 = 21 000
    expect(await kpi(qaUser, 'pipeline', 'today', now)).toMatchObject({ value: 21_000, prevValue: 20_000 });
    // «Неделя» (конец 13.10): 12 000 ещё не было → 5 000 + 3 000 = 8 000
    expect(await kpi(qaUser, 'pipeline', 'week', now)).toMatchObject({ value: 21_000, prevValue: 8_000 });
    // «Квартал» (конец 22.07): только сделка 12.07 → 3 000
    expect(await kpi(qaUser, 'pipeline', 'quarter', now)).toMatchObject({ value: 21_000, prevValue: 3_000 });

    // «Срок сегодня» к вчера: вчера была 1 задача со сроком 19.10 (не 0 / не «сравнивать не с чем»)
    expect(await kpi(qaUser, 'todayDue', 'today', now)).toMatchObject({ value: 0, prevValue: 1 });
    // «Просрочено» к вчера: сегодня 1 просроченная (срок 19.10 < 20.10 00:00), вчера было 0
    expect(await kpi(qaUser, 'overdue', 'today', now)).toMatchObject({ value: 1, prevValue: 0 });
  });

  it('единственная неизменная открытая сделка (12 000 ₽), созданная вчера днём, даёт prevValue = 12 000, а в квартале — prevValue = 0 (не null)', SLOW, async () => {
    const solo = await user('Соло47', 'Asia/Yakutsk');
    const now = new Date('2026-10-20T07:39:00+09:00');
    await record('deal', {
      author: solo, data: { amount: 12_000 }, withStatus: true,
      createdAt: '2026-10-19T14:00:00+09:00',
    });
    expect(await kpi(solo, 'pipeline', 'today', now)).toMatchObject({ value: 12_000, prevValue: 12_000 });
    const quarter = await kpi(solo, 'pipeline', 'quarter', now);
    expect(quarter).toMatchObject({ value: 12_000, prevValue: 0 });
    expect(quarter?.prevValue).not.toBeNull();
  });
});
