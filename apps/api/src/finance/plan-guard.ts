import { currentAccountId, tx, type Db } from '../db.js';
import type { PlanKind } from './plan-cell.js';

/** Один ключ на год и бюджет, чтобы массовая вставка не пересеклась с согласованием. */
export function withPlanLock<T>(kind: PlanKind, year: number, fn: (db: Db, account: number) => Promise<T>) {
  const account = currentAccountId();
  if (account == null) throw Object.assign(new Error('Нет контекста аккаунта'), { status: 401 });
  return tx(async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`fin-plan:${account}:${kind}:${year}`]);
    return fn(db, account);
  });
}

/** Блокировки действуют и при выключенном интерфейсе. Заполнение года неделимо. */
export function editDraft<T>(
  kind: PlanKind, year: number, month: number | null, userId: number | null,
  expected: number | readonly number[] | undefined,
  edit: (db: Db, account: number, touched: Set<number>) => Promise<T>,
) {
  return withPlanLock(kind, year, async (db, account) => {
    const { rows } = await db.query<{ month: number; state: string; revision: number }>(
      `SELECT DISTINCT ON (month) month, state, revision FROM fin_plan_events
        WHERE account_id=$1 AND kind=$2 AND year=$3 AND ($4::smallint IS NULL OR month=$4)
        ORDER BY month, version DESC`, [account, kind, year, month]);
    if (rows.some((r) => r.state !== 'draft')) {
      throw Object.assign(new Error('План заблокирован. Для редактирования нужен черновик месяца.'), { status: 409 });
    }
    // До первого возврата старые клиенты могут передавать только версию ячейки.
    // После возврата даже неизменённая сумма относится уже к другому черновику.
    const monthsToCheck = month == null ? Array.from({ length: 12 }, (_, i) => i + 1) : [month];
    const revisionOf = (m: number) => rows.find((r) => r.month === m)?.revision ?? 1;
    if (monthsToCheck.some((m) => {
      const requested = typeof expected === 'number' ? expected : expected?.[m - 1];
      return (requested ?? 1) !== revisionOf(m);
    })) {
      throw Object.assign(new Error('Редакция плана изменилась. Обновите отчёт и проверьте суммы.'), { status: 409 });
    }
    const touched = new Set<number>();
    const result = await edit(db, account, touched);
    if (userId != null && touched.size) {
      const months = [...touched];
      const revisions = months.map(revisionOf);
      await db.query(
        `INSERT INTO fin_plan_authors (account_id, kind, year, month, revision, user_id)
         SELECT $1, $2, $3, m, r, $4 FROM unnest($5::smallint[], $6::integer[]) AS a(m,r)
         ON CONFLICT DO NOTHING`, [account, kind, year, userId, months, revisions]);
    }
    return result;
  });
}
