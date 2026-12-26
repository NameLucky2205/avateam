import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Db } from '../db.js';
import { TABLES } from './plan-cell.js';
import { withPlanLock } from './plan-guard.js';

const kind = z.enum(['bdr', 'money']);
const year = z.number().int().min(2000).max(2100);
const action = z.enum(['submit', 'approve', 'return', 'revise', 'close', 'requestReopen', 'reopen', 'denyReopen']);
export const planQuery = z.object({ kind, year: z.coerce.number().pipe(year) }).strict();
export const planCommand = z.object({
  kind, year, month: z.number().int().min(1).max(12), action,
  version: z.number().int().min(0).max(2_147_483_646),
  token: z.string().regex(/^[0-9a-f]{64}$/),
  reason: z.string().trim().max(500).default(''),
}).strict().refine((v) => v.reason || v.action === 'submit' || v.action === 'approve', {
  message: 'Укажите причину решения', path: ['reason'],
});

type Plan = z.infer<typeof planQuery>;
type Command = z.infer<typeof planCommand>;
type Action = Command['action'];
type State = 'draft' | 'submitted' | 'approved' | 'closed' | 'reopening';
interface Actor { userId: number; edit: boolean; approve: boolean; control: boolean; hasOtherApprover: boolean }
interface EventRow {
  month: number; state: State; version: number; revision: number; token: string;
  action: Action; actor_id: number; created_at: Date; reason: string;
}
interface Snapshot {
  month: number; income: string; expense: string;
  cells: Array<{ ref: string; section: 'income' | 'expense'; title: string; amount: string; version: string }>;
  edited: boolean;
}
const targets: Record<Action, State> = {
  submit: 'submitted', approve: 'approved', return: 'draft', revise: 'draft', close: 'closed',
  requestReopen: 'reopening', reopen: 'approved', denyReopen: 'closed',
};

function allowed(actor: Actor, latest: EventRow | undefined, snap: Snapshot | undefined, edited: boolean): Action[] {
  const independent = latest?.actor_id !== actor.userId;
  switch (latest?.state ?? 'draft') {
    case 'draft': return actor.edit && actor.hasOtherApprover && snap?.cells.length ? ['submit'] : [];
    case 'submitted':
      if (!actor.approve) return [];
      return independent && !edited ? ['approve', 'return'] : ['return'];
    case 'approved': {
      const actions: Action[] = [];
      if (actor.edit) actions.push('revise');
      if (actor.control) actions.push('close');
      return actions;
    }
    case 'closed': return actor.control && actor.hasOtherApprover ? ['requestReopen'] : [];
    case 'reopening': return actor.approve && independent ? ['reopen', 'denyReopen'] : [];
  }
}

async function readPlan(db: Db, account: number, plan: Plan, actor: Actor) {
  const { kind, year } = plan;
  const key = [account, kind, year];
  const t = TABLES[kind];
  // Не включаем updated_by в отпечаток. При удалении пользователя внешний ключ
  // обнуляется, само содержание бюджета и версия ячейки не меняются.
  const { rows: snapshots } = await db.query<Snapshot>(
    `SELECT month,
        coalesce(sum(amount) FILTER (WHERE section='income'), 0.00)::text AS income,
        coalesce(sum(amount) FILTER (WHERE section='expense'), 0.00)::text AS expense,
        coalesce(bool_or(updated_by=$3), false) AS edited,
        jsonb_agg(jsonb_build_object(
          'ref', ${t.ref}, 'title', ${t.title}, 'section', section, 'amount', amount::text,
          'version', extract(epoch from updated_at)::text
        ) ORDER BY section, ${t.ref}) AS cells
       FROM ${t.table} WHERE account_id=$1 AND year=$2
       GROUP BY month`, [account, year, actor.userId]);
  const { rows: history } = await db.query<EventRow>(
    `SELECT month,state,version,revision,token,action,actor_id,created_at,reason
       FROM fin_plan_events WHERE account_id=$1 AND kind=$2 AND year=$3
       ORDER BY month,version DESC`, key);
  const { rows: authored } = await db.query<{ month: number; revision: number }>(
    `SELECT month,revision FROM fin_plan_authors WHERE account_id=$1 AND kind=$2 AND year=$3 AND user_id=$4`,
    [...key, actor.userId]);

  const months = Array.from({ length: 12 }, (_, i) => {
    const month = i + 1;
    const snap = snapshots.find((r) => r.month === month);
    const cells = snap?.cells ?? [];
    const events = history.filter((e) => e.month === month);
    const latest = events[0];
    const revision = latest?.revision ?? 1;
    const edited = snap?.edited || authored.some((a) => a.month === month && a.revision === revision);
    const token = createHash('sha256').update(JSON.stringify([account, kind, year, month, cells])).digest('hex');
    const state = latest?.state ?? 'draft';
    if (state !== 'draft' && latest?.token !== token) {
      throw Object.assign(new Error('Суммы отличаются от переданного плана. Нужна проверка журнала согласований.'), { status: 409 });
    }
    return {
      month, revision, state, token, version: latest?.version ?? 0, actions: allowed(actor, latest, snap, edited),
      hasOtherApprover: actor.hasOtherApprover,
      income: snap?.income ?? '0.00', expense: snap?.expense ?? '0.00', cells: cells.length,
      versions: cells.map(({ section, ref, version }) => ({ section, ref, version })),
      history: events.map((e) => ({
        action: e.action, userId: e.actor_id, at: e.created_at.toISOString(), reason: e.reason, revision: e.revision,
      })),
    };
  });
  return { report: { kind, year, months }, snapshots, history };
}

export function planControl(plan: Plan | Command, actor: Actor) {
  const { kind, year } = plan;
  return withPlanLock(kind, year, async (db, account) => {
    const { report, snapshots, history } = await readPlan(db, account, plan, actor);
    if (!('action' in plan)) return report;
    const { month, version, action, reason, token } = plan;
    const current = report.months[month - 1]!;
    const last = history.find((r) => r.month === month);
    // Повтор после обрыва связи безопасен только для того же решения и автора.
    if (last?.version === version + 1 && last.action === action && last.token === token &&
      last.reason === reason && last.actor_id === actor.userId) return report;
    if (version !== current.version || token !== current.token) {
      throw Object.assign(new Error('План изменился. Обновите отчёт и проверьте суммы.'), { status: 409 });
    }
    if (!current.actions.includes(action)) {
      throw Object.assign(new Error('Это решение недоступно для вашей роли или состояния месяца.'), { status: 403 });
    }
    const state = targets[action];
    const revision = current.revision + (state === 'draft' ? 1 : 0);
    const snapshot = action === 'submit' ? JSON.stringify(snapshots.find((r) => r.month === month)!.cells) : null;
    await db.query(
      `INSERT INTO fin_plan_events (account_id,kind,year,month,version,revision,state,action,actor_id,reason,token,snapshot)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb)`,
      [account, kind, year, month, version + 1, revision, state, action, actor.userId, reason, token, snapshot]);
    return (await readPlan(db, account, plan, actor)).report;
  });
}
