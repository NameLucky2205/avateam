// Рассылка отчётов по расписанию.
//
// Устройство повторяет planners: schedule в JSONB, next_run_at как точка
// захвата, свип в воркере. Отчёт считается тем же runReport, а письмо
// собирается той же раскладкой, что и выгрузка (reports-export), — иначе
// письмо и экран показывали бы разные числа.
import { z } from 'zod';
import { advanceSchedule, localDayOfMonth, shiftDate } from '@avateam/shared';
import { pool, bypassQuery, runWithAccount } from './db.js';
import { runWithActorPermissions, runWithPermissionRole } from './permission-context.js';
import { can, viewableObjectTypeIds } from './permissions.js';
import { accountId, accountTimezone } from './metamodel.js';
import { datesTimeZone } from './user-timezone.js';
import { log } from './logger.js';
import { runReport, visibleReportDefinitions, type ReportConfig } from './reports.js';
import { resolveReportConfig } from './reports-resolve.js';
import { reportToHtml, reportToText } from './reports-export.js';
import { sendMessage } from './email/model.js';
import type { Viewer } from './records.js';
import type { Role } from './auth/sessions.js';
import { reportSubscriptionRecipientsSchema } from './security/bounded-array.js';

const lg = log('report-subs');

/** За один тик обрабатываем ограниченную пачку — как у планировщиков. */
const TICK_BATCH_LIMIT = 50;

export type SubscriptionFreq = 'daily' | 'weekly' | 'monthly';

export interface SubscriptionSchedule {
  freq: SubscriptionFreq;
  interval: number;
  /** Исходное число месяца (1–31) для monthly: февраль не сбивает серию на 28-е. */
  monthDay?: number;
}

export interface ReportSubscription {
  id: number;
  reportId: number;
  reportName: string;
  recipients: string[];
  schedule: SubscriptionSchedule;
  nextRunAt: string;
  lastRunAt: string | null;
  lastError: string | null;
  isActive: boolean;
}

// Адрес проверяет reportSubscriptionRecipientsSchema той же простой формой,
// что и почтовый композер: строгая проверка e-mail здесь не нужна, отправку делает SMTP.
export const subscriptionInputSchema = z.object({
  reportId: z.number().int().positive(),
  recipients: reportSubscriptionRecipientsSchema,
  schedule: z.object({
    freq: z.enum(['daily', 'weekly', 'monthly']),
    interval: z.number().int().min(1).max(52),
    monthDay: z.number().int().min(1).max(31).optional(),
  }),
  /** Первый запуск; по умолчанию — через один интервал от «сейчас». */
  startAt: z.string().datetime({ offset: true }).optional(),
});
export type SubscriptionInput = z.infer<typeof subscriptionInputSchema>;

interface SubRow {
  id: number;
  reportId: number;
  reportName: string;
  recipients: string[];
  schedule: SubscriptionSchedule;
  nextRunAt: Date | string;
  lastRunAt: Date | string | null;
  lastError: string | null;
  isActive: boolean;
}

function iso(v: Date | string | null): string | null {
  if (v == null) return null;
  return v instanceof Date ? v.toISOString() : String(v);
}

function toSub(row: SubRow): ReportSubscription {
  return {
    id: Number(row.id),
    reportId: Number(row.reportId),
    reportName: row.reportName,
    recipients: row.recipients ?? [],
    schedule: row.schedule,
    nextRunAt: iso(row.nextRunAt) ?? '',
    lastRunAt: iso(row.lastRunAt),
    lastError: row.lastError,
    isActive: row.isActive,
  };
}

const SELECT_COLUMNS =
  `s.id, s.report_id AS "reportId", r.name AS "reportName", s.recipients, s.schedule,
   s.next_run_at AS "nextRunAt", s.last_run_at AS "lastRunAt", s.last_error AS "lastError",
   s.is_active AS "isActive"`;

/** Подписки аккаунта, свежие сверху. */
export async function listSubscriptions(role: Role = 'member'): Promise<ReportSubscription[]> {
  const acc = await accountId();
  const rows = (await pool.query(
    `SELECT ${SELECT_COLUMNS}, r.config
       FROM report_subscriptions s JOIN reports r ON r.id = s.report_id AND r.account_id = s.account_id
      WHERE s.account_id = $1 ORDER BY s.id DESC`,
    [acc]
  )).rows as (SubRow & { config: ReportConfig })[];
  const visible = await visibleReportDefinitions(rows.map((r) => r.config), role);
  return rows.filter((r) => visible.has(r.config)).map(toSub);
}

/**
 * Зафиксировать исходное число месяца для monthly, если оно ещё не задано.
 * Для daily/weekly поле monthDay не добавляем — расписание остаётся чистым.
 */
export function withSubscriptionMonthlyAnchor(
  schedule: SubscriptionSchedule,
  reference: Date,
  timeZone: string,
): SubscriptionSchedule {
  if (schedule.freq !== 'monthly') {
    return { freq: schedule.freq, interval: schedule.interval };
  }
  const monthDay = schedule.monthDay ?? localDayOfMonth(reference, timeZone);
  return { freq: 'monthly', interval: schedule.interval, monthDay };
}

/**
 * Вычислить следующий будущий запуск рассылки и расписание с сохранённым
 * anchor-днём в часовом поясе аккаунта (GitLab #654, #653, #505).
 */
export function computeNextSubscriptionRun(
  currentNextRunAt: Date,
  schedule: SubscriptionSchedule,
  timeZone: string,
  now: Date = new Date(),
): { nextRunAt: Date; schedule: SubscriptionSchedule } {
  const anchored = withSubscriptionMonthlyAnchor(schedule, currentNextRunAt, timeZone);
  const nextRunAt = advanceSchedule(currentNextRunAt, anchored.freq, anchored.interval, {
    now,
    timeZone,
    anchorDay: anchored.monthDay,
    minSteps: 1,
  });
  return { nextRunAt, schedule: anchored };
}

export async function createSubscription(
  input: SubscriptionInput, createdBy: number | null
): Promise<ReportSubscription> {
  const acc = await accountId();

  // Отчёт обязан принадлежать аккаунту: без проверки подписка на чужой id
  // молча создалась бы и падала в свипе.
  const report = (await pool.query(
    'SELECT id FROM reports WHERE id = $1 AND account_id = $2', [input.reportId, acc]
  )).rows[0];
  if (!report) {
    throw Object.assign(new Error('Отчёт не найден'), { status: 404 });
  }

  const tz = await accountTimezone();
  const now = new Date();
  let start: Date;
  let schedule: SubscriptionSchedule;
  if (input.startAt) {
    start = new Date(input.startAt);
    schedule = withSubscriptionMonthlyAnchor(input.schedule, start, tz);
  } else {
    schedule = withSubscriptionMonthlyAnchor(input.schedule, now, tz);
    start = shiftDate(now, schedule.freq, schedule.interval, {
      timeZone: tz,
      anchorDay: schedule.monthDay,
    });
  }

  const row = (await pool.query(
    `INSERT INTO report_subscriptions
       (account_id, report_id, recipients, schedule, next_run_at, created_by)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id`,
    [acc, input.reportId, input.recipients, JSON.stringify(schedule),
     start.toISOString(), createdBy]
  )).rows[0] as { id: number };

  const created = (await pool.query(
    `SELECT ${SELECT_COLUMNS}
       FROM report_subscriptions s JOIN reports r ON r.id = s.report_id
      WHERE s.id = $1`,
    [row.id]
  )).rows[0] as SubRow;
  return toSub(created);
}

/** Включить/выключить подписку. Возвращает false, если её нет в аккаунте. */
export async function setSubscriptionActive(id: number, active: boolean): Promise<boolean> {
  const acc = await accountId();
  if (!active) {
    const r = await pool.query(
      'UPDATE report_subscriptions SET is_active = FALSE WHERE id = $1 AND account_id = $2',
      [id, acc]
    );
    return (r.rowCount ?? 0) > 0;
  }

  const row = (await pool.query(
    `SELECT is_active AS "isActive", schedule, next_run_at AS "nextRunAt"
       FROM report_subscriptions
      WHERE id = $1 AND account_id = $2`,
    [id, acc]
  )).rows[0] as { isActive: boolean; schedule: SubscriptionSchedule; nextRunAt: Date | string } | undefined;
  if (!row) return false;

  const now = new Date();
  const currentNext = new Date(row.nextRunAt);
  if (!row.isActive && currentNext.getTime() <= now.getTime()) {
    const tz = await accountTimezone();
    const anchored = withSubscriptionMonthlyAnchor(row.schedule, currentNext, tz);
    const next = advanceSchedule(currentNext, anchored.freq, anchored.interval, {
      now,
      timeZone: tz,
      anchorDay: anchored.monthDay,
      minSteps: 0,
    });
    const r = await pool.query(
      `UPDATE report_subscriptions
          SET is_active = TRUE, next_run_at = $1, schedule = $2
        WHERE id = $3 AND account_id = $4`,
      [next.toISOString(), JSON.stringify(anchored), id, acc]
    );
    return (r.rowCount ?? 0) > 0;
  }

  const r = await pool.query(
    'UPDATE report_subscriptions SET is_active = TRUE WHERE id = $1 AND account_id = $2',
    [id, acc]
  );
  return (r.rowCount ?? 0) > 0;
}

export async function deleteSubscription(id: number): Promise<void> {
  const acc = await accountId();
  await pool.query('DELETE FROM report_subscriptions WHERE id = $1 AND account_id = $2', [id, acc]);
}

// ─── Свип ────────────────────────────────────────────────────────────────────

interface DueRow {
  id: number;
  account_id: number;
  report_id: number;
  report_name: string;
  config: ReportConfig | null;
  recipients: string[];
  schedule: SubscriptionSchedule;
  next_run_at: string;
  created_by: number | null;
}

/**
 * Права создателя подписки — с ними и считается отчёт для письма.
 *
 * Роль и is_staff читаем из БД, а не подставляем: с фиктивным viewer'ом письмо
 * показало бы человеку записи, которых он не видит в интерфейсе. Удалённый
 * автор — остановка с понятной ошибкой, а не рассылка «от кого-то».
 */
async function viewerOfCreator(userId: number | null): Promise<Viewer> {
  if (userId == null) {
    throw new Error('Автор подписки удалён — некому определить видимость записей');
  }
  const row = (await pool.query(
    `SELECT role, COALESCE(is_staff, FALSE) AS "isStaff" FROM users WHERE id = $1 AND account_id=$2 AND status='active'`,
    [userId, await accountId()]
  )).rows[0] as { role: Role; isStaff: boolean } | undefined;
  if (!row) {
    throw new Error('Автор подписки удалён — некому определить видимость записей');
  }
  return { userId, role: row.role, isStaff: row.isStaff };
}

/**
 * Собрать и поставить в очередь письмо с отчётом.
 *
 * Вынесено отдельно от свипа: планирование (захват, сдвиг, ошибка) и доставка
 * проверяются по отдельности, а тут — только «посчитать и отправить».
 */
export async function deliverSubscription(row: DueRow): Promise<void> {
  if (!Number.isSafeInteger(row.account_id) || row.account_id <= 0) throw new Error('Не определён аккаунт подписки');
  return runWithAccount(row.account_id, async () => {
    // Свип прочитал очередь через bypass. Перед вычислением повторно берём
    // автора, получателей и конфиг уже под RLS: подписку могли выключить/изменить.
    const current = (await pool.query<DueRow>(
      `SELECT s.id,s.account_id,s.report_id,r.name AS report_name,r.config,
              s.recipients,s.schedule,s.next_run_at,s.created_by
         FROM report_subscriptions s JOIN reports r ON r.id=s.report_id AND r.account_id=s.account_id
        WHERE s.account_id=$1 AND s.id=$2 AND s.is_active=TRUE`, [row.account_id, row.id],
    )).rows[0];
    if (!current) throw new Error('Подписка или отчёт недоступны');
    const viewer = await viewerOfCreator(current.created_by);
    const config = current.config;
    if (!config) throw new Error('У отчёта нет конфигурации');
    // Начинаем со свежей роли даже при прямом вызове из устаревшего контекста.
    await runWithPermissionRole(viewer.userId, () => runWithActorPermissions(viewer.userId, async () => {
      const effective = await resolveReportConfig(config, viewer.role);
      const readable = effective.objectTypeKey
        ? await can(effective.objectTypeKey, viewer.role, 'view')
        : (await viewableObjectTypeIds(viewer.role))?.length !== 0;
      if (!readable) throw Object.assign(new Error('У автора подписки нет прав на данные отчёта'), { status: 403 });
      const timeZone = await datesTimeZone(viewer.userId);
      const result = await runReport(effective, viewer, { timeZone });
      const titles = { rowsTitle: 'Значение', ...(config.dimension2 ? { columnsTitle: 'Колонки' } : {}) };
      const heading = current.report_name;
      await sendMessage({ userId: viewer.userId, role: viewer.role }, {
        to: current.recipients.join(', '),
        subject: `Отчёт: ${heading}`,
        text: reportToText(result, titles, heading, effective.formulas, timeZone),
        html: reportToHtml(result, titles, heading, effective.formulas, timeZone),
      });
    }));
  });
}

/**
 * Свип подписок: у кого наступил срок — посчитать и отправить.
 *
 * Claim-first, как у планировщиков: расписание продвигается АТОМАРНО до
 * отправки. Иначе упавшая отправка оставила бы next_run_at в прошлом, и
 * подписка молотила бы в каждом тике.
 */
export async function tickReportSubscriptions(): Promise<void> {
  try {
    const due = (await bypassQuery(
      `SELECT s.id, s.account_id, s.report_id, r.name AS report_name, r.config,
              s.recipients, s.schedule, s.next_run_at, s.created_by
         FROM report_subscriptions s
         JOIN reports r ON r.id = s.report_id
        WHERE s.is_active = TRUE AND s.next_run_at <= now()
        ORDER BY s.next_run_at
        LIMIT $1`,
      [TICK_BATCH_LIMIT]
    )).rows as DueRow[];

    let sent = 0;
    for (const row of due) {
      await runWithAccount(row.account_id, async () => {
        const tz = await accountTimezone();
        const { nextRunAt: next, schedule: nextSchedule } = computeNextSubscriptionRun(
          new Date(row.next_run_at),
          row.schedule,
          tz,
          new Date(),
        );
        const claimed = await pool.query(
          `UPDATE report_subscriptions
              SET next_run_at = $1, schedule = $2, last_run_at = now()
            WHERE id = $3 AND is_active = TRUE AND next_run_at <= now()`,
          [next.toISOString(), JSON.stringify(nextSchedule), row.id]
        );
        if (!claimed.rowCount) return; // захвачена другим тиком либо выключена

        try {
          await deliverSubscription(row);
          await pool.query('UPDATE report_subscriptions SET last_error = NULL WHERE id = $1', [row.id]);
          sent += 1;
        } catch (err) {
          // Ошибку сохраняем в строке: иначе подписка молча не работает, и
          // человек узнаёт об этом только по отсутствию письма.
          const message = err instanceof Error ? err.message : String(err);
          await pool.query(
            'UPDATE report_subscriptions SET last_error = $1 WHERE id = $2',
            [message.slice(0, 500), row.id]
          );
          lg.error({ err, subscriptionId: row.id }, 'не удалось отправить отчёт');
        }
      });
    }
    if (sent > 0) lg.info({ sent }, 'отчёты разосланы');
  } catch (err) {
    lg.error({ err }, 'свип подписок упал');
  }
}
