/*
 * Фоновый проход SLA по серьёзности задач разработки (GitLab #333).
 *
 * Проверяет открытые задачи (object_type = 'task') с серьёзностью P0/P1 и
 * эффективным сроком SLA: COALESCE(data->>'slaDeadlineAt', due_at).
 *  1) За 24 часа до срока (ещё не просрочено) — отправляет исполнителям
 *     уведомление типа 'sla_warning' и фиксирует reminder_24h_sent_at в
 *     dev_severity_sla_notices (один раз на каждый дедлайн).
 *  2) После просрочки (now > deadline) — отправляет исполнителям уведомление
 *     типа 'sla_breached', эмитит доменное событие 'record.sla_breached'
 *     (маппится на workflow-триггер 'sla_breached') и фиксирует breach_notified_at.
 *
 * Изоляция аккаунтов: модуль НЕ импортирует bypassQuery/bypassConnect.
 * Воркер передаёт cross-account выборку аккаунтов через deps.queryAllAccounts,
 * а обработка каждого аккаунта идёт внутри runWithAccount обычным RLS-пулом.
 */
import type pg from 'pg';
import { pool, runWithAccount, tx } from '../db.js';
import { emit } from '../events.js';
import { log } from '../logger.js';
import { notifyMany } from '../notifications.js';
import type { Scheduler } from '../runtime/scheduler.js';
import { singleFlight } from '../single-flight.js';
import {
  normalizeSlaSeverity,
  SLA_WARNING_WINDOW_MS,
  type SlaSeverity,
} from './severity-sla.js';
import { projectKeysOfRecords, projectTaskKey } from './project-key.js';

const lg = log('severity-sla');

/** Период фоновой проверки SLA по серьёзности (10 минут). */
export const SEVERITY_SLA_INTERVAL_MS = 10 * 60_000;
const BATCH_LIMIT_PER_ACCOUNT = 200;

type QueryFn = (text: string, params?: unknown[]) => Promise<{ rows: unknown[]; rowCount?: number | null }>;

export interface SeveritySlaTickDeps {
  /** Cross-account выборка аккаунтов (воркер передаёт bypassQuery; по умолчанию pool.query). */
  queryAllAccounts?: QueryFn;
  /** Обёртка контекста аккаунта (по умолчанию runWithAccount). */
  runInAccount?: <T>(accountId: number, fn: () => Promise<T>) => Promise<T>;
  /** SQL-запросы внутри аккаунта (по умолчанию pool.query). */
  query?: QueryFn;
  /** Транзакция внутри аккаунта (по умолчанию tx). */
  runTx?: <T>(fn: (client: pg.PoolClient) => Promise<T>) => Promise<T>;
}

export interface SeveritySlaTickResult {
  accountsChecked: number;
  remindersSent: number;
  breachesNotified: number;
}

export function formatSeveritySlaWarningText(
  severity: SlaSeverity, recordId: number, title?: string | null, projectKey?: string | null,
): string {
  const cleanTitle = title?.trim();
  const base = `Напоминание SLA (${severity}): до срока задачи ${projectTaskKey(recordId, projectKey)} осталось меньше 24 ч`;
  return cleanTitle ? `${base} — «${cleanTitle}»` : base;
}

export function formatSeveritySlaBreachText(
  severity: SlaSeverity, recordId: number, title?: string | null, projectKey?: string | null,
): string {
  const cleanTitle = title?.trim();
  const base = `Нарушен SLA (${severity}) по задаче ${projectTaskKey(recordId, projectKey)}`;
  return cleanTitle ? `${base} — «${cleanTitle}»` : base;
}

interface CandidateRow {
  id: number | string;
}

interface LockedSlaRow {
  id: number | string;
  title: string | null;
  authorId: number | string | null;
  deletedAt: Date | string | null;
  deleteRequestedAt: Date | string | null;
  statusActive: boolean | null;
  severity: string | null;
  deadlineAt: Date | string | null;
  noticeDeadlineAt: Date | string | null;
  reminder24hSentAt: Date | string | null;
  breachNotifiedAt: Date | string | null;
}

const EFFECTIVE_DEADLINE_SQL = `COALESCE(
  CASE WHEN (r.data->>'slaDeadlineAt') ~ '^\\d{4}-\\d{2}-\\d{2}[T ]\\d{2}:\\d{2}'
       THEN (r.data->>'slaDeadlineAt')::timestamptz
       ELSE NULL END,
  r.due_at
)`;

async function processOneRecord(
  client: pg.PoolClient,
  accountId: number,
  recordId: number,
  now: Date,
): Promise<'reminder' | 'breached' | 'skip'> {
  const row = (await client.query<LockedSlaRow>(
    `SELECT r.id,
            r.title,
            r.author_id AS "authorId",
            r.deleted_at AS "deletedAt",
            r.delete_requested_at AS "deleteRequestedAt",
            s.active AS "statusActive",
            UPPER(btrim(COALESCE(r.data->>'severity', ''))) AS severity,
            ${EFFECTIVE_DEADLINE_SQL} AS "deadlineAt",
            n.deadline_at AS "noticeDeadlineAt",
            n.reminder_24h_sent_at AS "reminder24hSentAt",
            n.breach_notified_at AS "breachNotifiedAt"
       FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id
       LEFT JOIN statuses s ON s.id = r.status_id
       LEFT JOIN dev_severity_sla_notices n
              ON n.record_id = r.id AND n.account_id = r.account_id
      WHERE r.id = $1 AND r.account_id = $2 AND ot.key = 'task'
        FOR UPDATE OF r`,
    [recordId, accountId],
  )).rows[0];

  if (!row || row.deletedAt != null || row.deleteRequestedAt != null || row.statusActive === false) {
    return 'skip';
  }

  const sev = normalizeSlaSeverity(row.severity);
  if (!sev || !row.deadlineAt) return 'skip';

  const deadline = new Date(row.deadlineAt);
  if (!Number.isFinite(deadline.getTime())) return 'skip';

  const sameDeadline = row.noticeDeadlineAt != null
    && new Date(row.noticeDeadlineAt).getTime() === deadline.getTime();
  const remainingMs = deadline.getTime() - now.getTime();

  const assignees = (await client.query<{ userId: number | string }>(
    `SELECT user_id AS "userId" FROM record_assignees WHERE record_id = $1 AND role = 'assignee'`,
    [recordId],
  )).rows.map((a) => Number(a.userId));
  const recipients = assignees.length > 0
    ? assignees
    : (row.authorId != null ? [Number(row.authorId)] : []);

  if (remainingMs < 0) {
    if (sameDeadline && row.breachNotifiedAt != null) return 'skip';

    if (recipients.length > 0) {
      await notifyMany(
        accountId,
        recipients,
        'sla_breached',
        formatSeveritySlaBreachText(sev, recordId, row.title,
          (await projectKeysOfRecords([recordId], accountId, client)).get(recordId)),
        recordId,
        client,
      );
    }

    await emit(client, {
      accountId,
      aggregateType: 'record',
      aggregateId: recordId,
      type: 'record.sla_breached',
      payload: {
        recordId,
        objectTypeKey: 'task',
        severity: sev,
        deadlineAt: deadline.toISOString(),
        source: 'severity_sla',
      },
      actorId: null,
    });

    await client.query(
      `INSERT INTO dev_severity_sla_notices
         (record_id, account_id, deadline_at, reminder_24h_sent_at, breach_notified_at, updated_at)
       VALUES ($1, $2, $3, NULL, $4, now())
       ON CONFLICT (record_id) DO UPDATE SET
         deadline_at = EXCLUDED.deadline_at,
         reminder_24h_sent_at = CASE
           WHEN dev_severity_sla_notices.deadline_at = EXCLUDED.deadline_at
           THEN dev_severity_sla_notices.reminder_24h_sent_at
           ELSE NULL
         END,
         breach_notified_at = EXCLUDED.breach_notified_at,
         updated_at = now()`,
      [recordId, accountId, deadline.toISOString(), now.toISOString()],
    );
    return 'breached';
  }

  if (remainingMs <= SLA_WARNING_WINDOW_MS) {
    if (sameDeadline && row.reminder24hSentAt != null) return 'skip';

    if (recipients.length > 0) {
      await notifyMany(
        accountId,
        recipients,
        'sla_warning',
        formatSeveritySlaWarningText(sev, recordId, row.title,
          (await projectKeysOfRecords([recordId], accountId, client)).get(recordId)),
        recordId,
        client,
      );
    }

    await client.query(
      `INSERT INTO dev_severity_sla_notices
         (record_id, account_id, deadline_at, reminder_24h_sent_at, breach_notified_at, updated_at)
       VALUES ($1, $2, $3, $4, NULL, now())
       ON CONFLICT (record_id) DO UPDATE SET
         deadline_at = EXCLUDED.deadline_at,
         reminder_24h_sent_at = EXCLUDED.reminder_24h_sent_at,
         breach_notified_at = CASE
           WHEN dev_severity_sla_notices.deadline_at = EXCLUDED.deadline_at
           THEN dev_severity_sla_notices.breach_notified_at
           ELSE NULL
         END,
         updated_at = now()`,
      [recordId, accountId, deadline.toISOString(), now.toISOString()],
    );
    return 'reminder';
  }

  return 'skip';
}

/**
 * Проход SLA по серьёзности задач (P0/P1) по аккаунтам.
 * Отправляет напоминание за 24 ч ('sla_warning') и уведомление + событие
 * 'record.sla_breached' при просрочке с дедупликацией по (record_id, deadline_at).
 */
export async function runSeveritySlaTick(
  now: Date = new Date(),
  deps: SeveritySlaTickDeps = {},
): Promise<SeveritySlaTickResult> {
  const queryAllAccounts: QueryFn = deps.queryAllAccounts ?? ((t, p) => pool.query(t, p));
  const runInAccount = deps.runInAccount ?? runWithAccount;
  const queryInAccount: QueryFn = deps.query ?? ((t, p) => pool.query(t, p));
  const runTx = deps.runTx ?? tx;

  const accounts = (await queryAllAccounts('SELECT id FROM accounts ORDER BY id'))
    .rows as { id: number | string }[];

  let remindersSent = 0;
  let breachesNotified = 0;

  for (const accRow of accounts) {
    const accId = Number(accRow.id);
    try {
      await runInAccount(accId, async () => {
        const candidates = (await queryInAccount(
          `WITH candidates AS (
             SELECT r.id,
                    ${EFFECTIVE_DEADLINE_SQL} AS "deadlineAt",
                    n.deadline_at AS "noticeDeadlineAt",
                    n.reminder_24h_sent_at AS "reminder24hSentAt",
                    n.breach_notified_at AS "breachNotifiedAt"
               FROM records r
               JOIN object_types ot ON ot.id = r.object_type_id
               LEFT JOIN statuses s ON s.id = r.status_id
               LEFT JOIN dev_severity_sla_notices n
                      ON n.record_id = r.id AND n.account_id = r.account_id
              WHERE r.account_id = $1
                AND ot.key = 'task'
                AND r.deleted_at IS NULL
                AND r.delete_requested_at IS NULL
                AND s.active IS DISTINCT FROM false
                AND UPPER(btrim(COALESCE(r.data->>'severity', ''))) IN ('P0', 'P1')
           )
           SELECT id
             FROM candidates
            WHERE "deadlineAt" IS NOT NULL
              AND (
                ($2::timestamptz > "deadlineAt"
                  AND ("breachNotifiedAt" IS NULL OR "noticeDeadlineAt" IS DISTINCT FROM "deadlineAt"))
                OR
                ($2::timestamptz <= "deadlineAt"
                  AND "deadlineAt" - $2::timestamptz <= interval '24 hours'
                  AND ("reminder24hSentAt" IS NULL OR "noticeDeadlineAt" IS DISTINCT FROM "deadlineAt"))
              )
            ORDER BY "deadlineAt" ASC, id ASC
            LIMIT $3`,
          [accId, now.toISOString(), BATCH_LIMIT_PER_ACCOUNT],
        )).rows as CandidateRow[];

        for (const cand of candidates) {
          const recId = Number(cand.id);
          try {
            const outcome = await runTx((client) => processOneRecord(client, accId, recId, now));
            if (outcome === 'reminder') remindersSent += 1;
            else if (outcome === 'breached') breachesNotified += 1;
          } catch (err) {
            lg.error({ err, accountId: accId, recordId: recId }, 'severity SLA record failed');
          }
        }
      });
    } catch (err) {
      lg.error({ err, accountId: accId }, 'severity SLA account sweep failed');
    }
  }

  return {
    accountsChecked: accounts.length,
    remindersSent,
    breachesNotified,
  };
}

/** Зарегистрировать периодический цикл SLA по серьёзности в планировщике воркера. */
export function registerSeveritySlaLoop(
  scheduler: Scheduler,
  queryAllAccounts: QueryFn,
  startupDelayMs: number,
): void {
  const tick = singleFlight(() =>
    runSeveritySlaTick(undefined, { queryAllAccounts })
      .then(({ remindersSent, breachesNotified }) => {
        if (remindersSent || breachesNotified) {
          lg.info({ remindersSent, breachesNotified }, 'проход SLA по серьёзности задач выполнен');
        }
      }),
  );
  scheduler.every(() => {
    return tick().catch((err) => lg.error({ err }, 'severity SLA loop tick failed'));
  }, SEVERITY_SLA_INTERVAL_MS);
  scheduler.after(() => {
    return tick().catch((err) => lg.error({ err }, 'severity SLA startup tick failed'));
  }, startupDelayMs);
  lg.info('severity SLA loop started');
}
