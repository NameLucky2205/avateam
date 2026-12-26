import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { pool } from '../src/db.js';
import { runReport as runReportInAccount, type ReportConfig } from '../src/reports.js';
import type { Viewer } from '../src/records.js';
import { testActorId } from './task-fixture.js';
import { withTestAccount } from './account-context.js';

const runReport = withTestAccount(runReportInAccount);

/**
 * «Итого» плоского отчёта.
 *
 * Регресс: итог складывался из ПОКАЗАННЫХ строк. Для среднего это давало
 * бессмыслицу (сумма средних по статусам вместо среднего по выборке), а при
 * обрезке потолком занижалось даже количество — крупная цифра на карточке
 * отчёта врала, и по ней принимали решения.
 *
 * Второй регресс: потолок брал первые 50 строк в порядке показа, то есть у
 * линии времени — самые СТАРЫЕ периоды. Отчёт «по дням за год» показывал
 * январь-февраль и молчал про остальное.
 */
const MARK = `RTOT-${Date.now()}`;
const GROUPS = 60; // заведомо больше потолка в 50 строк

let viewer: Viewer;
let objectTypeId: number;
let accountId: number;

/** Запись с заданными датой создания и суммой — мимо правил задач, они тут не важны. */
async function record(title: string, createdAt: string, amount: number): Promise<void> {
  await pool.query(
    `INSERT INTO records (account_id, object_type_id, title, data, created_at)
     VALUES ($1, $2, $3, $4::jsonb, $5)`,
    [accountId, objectTypeId, title, JSON.stringify({ amount }), createdAt]
  );
}

const byDay: ReportConfig = {
  objectTypeKey: 'task',
  dimension: { kind: 'date', dateGranularity: 'day' },
  metric: { kind: 'count' },
  chartType: 'line',
};

beforeAll(async () => {
  viewer = { userId: await testActorId(), role: 'owner', isStaff: true };
  const row = (await pool.query(
    `SELECT ot.id, ot.account_id AS "accountId" FROM object_types ot WHERE ot.key = 'task' LIMIT 1`
  )).rows[0] as { id: number; accountId: number };
  objectTypeId = row.id;
  accountId = row.accountId;

  // 60 дней подряд, по одной записи в день; суммы разные — есть что усреднять.
  for (let i = 0; i < GROUPS; i += 1) {
    const day = new Date(Date.UTC(2029, 0, 1 + i, 12, 0, 0)).toISOString();
    await record(`${MARK}-${i}`, day, (i + 1) * 100);
  }
  // 60 вставок записей под параллельной нагрузкой сьютов не укладываются
  // в 10 с дефолтного таймаута хука.
}, 120000);

afterAll(async () => {
  await pool.query(`DELETE FROM records WHERE title LIKE $1 || '%'`, [MARK]);
});

// Наши записи лежат в 2029 году — окно отчёта отсекает всё остальное,
// чужие данные аккаунта в счёт не идут.
// Записи без исполнителя: отчёт смотрит все задачи, а не личный срез «мои».
const period = { dateFrom: '2029-01-01T00:00:00.000Z', dateTo: '2029-04-01T00:00:00.000Z', taskScope: 'all' as const };

describe('итог плоского отчёта', () => {
  it('среднее — это среднее по выборке, а не сумма средних по группам', async () => {
    const res = await runReport(
      { ...byDay, metric: { kind: 'avg', fieldKey: 'amount' } },
      viewer,
      period
    );
    // Суммы 100…6000 по одной в день: среднее — 3050, сумма средних — 183 000.
    expect(res.total).toBeCloseTo(3050, 6);
  });

  it('минимум — это минимум по выборке', async () => {
    const res = await runReport(
      { ...byDay, metric: { kind: 'min', fieldKey: 'amount' } },
      viewer,
      period
    );
    expect(res.total).toBe(100);
  });

  it('количество не занижается обрезкой строк', async () => {
    const res = await runReport(byDay, viewer, period);
    expect(res.rows.length).toBeLessThan(GROUPS); // потолок сработал
    expect(res.truncated).toBe(true);
    expect(res.groupCount).toBe(GROUPS);
    expect(res.total).toBe(GROUPS); // по записи в день
  });

  it('у линии времени потолок отрезает старое, а не свежее', async () => {
    const res = await runReport(byDay, viewer, period);
    const labels = res.rows.map((r) => r.label);

    // Порядок показа — по возрастанию: график остаётся линией времени.
    expect(labels).toEqual([...labels].sort((a, b) => dayOf(a) - dayOf(b)));
    // И это ПОСЛЕДНИЕ дни периода, а не первые.
    expect(dayOf(labels[labels.length - 1]!)).toBe(dayOf(dayLabel(GROUPS - 1)));
    expect(dayOf(labels[0]!)).toBeGreaterThan(dayOf(dayLabel(0)));
  });
});

/** Порядковый номер дня из метки «01.01.2029» — для сравнения без разбора формата. */
function dayOf(label: string): number {
  const [d, m, y] = label.split('.').map(Number);
  return Date.UTC(y ?? 0, (m ?? 1) - 1, d ?? 1);
}

function dayLabel(i: number): string {
  const d = new Date(Date.UTC(2029, 0, 1 + i));
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${pad(d.getUTCDate())}.${pad(d.getUTCMonth() + 1)}.${d.getUTCFullYear()}`;
}
