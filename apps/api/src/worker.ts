import type pg from 'pg';
import { t } from '@avateam/shared';
import { purgeSeenEvents } from './channels/bots/store.js';
import { purgeExpiredCallRecordings } from './channels/call-recordings.js';
import { dropUnreferenced } from './files/gc.js';
import { pool, bypassQuery, bypassConnect, runWithAccount } from './db.js';
import { emit } from './events.js';
import { getPrefs, notifyMany } from './notifications.js';
import { runWithPermissionRole } from './permission-context.js';
import { recordVisibleTo } from './records.js';
import { lineOperators } from './helpdesk/operators.js';
import { escalationTick, scheduleEscalation } from './helpdesk/escalation.js';
import { slaAttentionTick } from './helpdesk/sla-attention.js';
import { channelFilesTick } from './channels/bots/files.js';
import { keyExpiryTick } from './mcp/key-expiry-notify.js';
import { notificationDigestTick } from './notification-digest.js';
import { EMAIL_RECIPIENTS_SQL, notificationEmailTick } from './notification-email.js';
import { tickCrmLifecycle } from './crm/lifecycle.js';
import { MEETING_REMINDER_DUE_SQL, sendMeetingReminder } from './calendar/meeting-reminders.js';
import { calendarSyncTick } from './calendar/sync-worker.js';

const CHANNEL_FILES_INTERVAL_MS = 20_000;
import { dispatchEvent, tickWebhookRetries } from './webhooks/delivery.js';
import { prepareDomainEvent, tickSchedules } from './workflows/triggers.js';
import { recomputeRecordCalc } from './calc.js';
import { tickPlanners } from './planners/model.js';
import { tickReportSubscriptions } from './report-subscriptions.js';
import { DUE_OUTBOX_SQL, sendQueuedMessage } from './email/model.js';
import { sendTelegram } from './channels/telegram.js';
import { projectRecordScopeSql } from './dev/project-access.js';
import { log } from './logger.js';
import { singleFlight } from './single-flight.js';
import { createScheduler, type Scheduler, type Stoppable } from './runtime/scheduler.js';
import {
  createHeartbeatWriter,
  getWorkerHealth,
  markWorkerStarted,
  recordTickError,
  recordTickSuccess,
  type WorkerHealth,
} from './runtime/worker-health.js';
import { drainQueue, failJob, MAX_JOBS_PER_TICK } from './outbox-drain.js';

export { getWorkerHealth, type WorkerHealth };
import { APP_LOGS_SWEEP_INTERVAL_MS, APP_LOGS_SWEEP_STARTUP_DELAY_MS, sweepAppLogs } from './app-logs/retention.js';
import { runBoardStaleAutomationSweep } from './dev/board-stale-automation.js';
import { registerSeveritySlaLoop } from './dev/severity-sla-worker.js';
import { registerReleaseRiskLoop } from './dev/release-risk-worker.js';
import { registerKbFreshnessLoop } from './knowledge/freshness.js';
import { ONEC_SYNC_INTERVAL_MINUTES } from './document-workflows/onec-status.js';

// Дочерние логгеры по подсистемам воркера (заменяют строковые префиксы [worker]/[sla]/…).
const lgWorker = log('worker');
const publishHeartbeat = createHeartbeatWriter({ query: bypassQuery });
const lgCalc = log('calc');
const lgReminder = log('reminder');
const lgMailOut = log('mail-outbox');
const lgSla = log('sla');
const lgWorkflow = log('workflow');
const lgWebhook = log('webhook');
const lgPlanners = log('planners');
const lgOnec = log('onec-sync');
const ONEC_SYNC_INTERVAL_MS = ONEC_SYNC_INTERVAL_MINUTES * 60_000;
const CALL_RECORDINGS_INTERVAL_MS = 60_000;
const ONEC_STARTUP_DELAY_MS = 2 * 60_000;
const lgReportSubs = log('report-subs');
const lgTrash = log('trash');
/** Сколько дней помнить принятые события ботов (защита от повторной доставки). */
const BOT_EVENTS_RETENTION_DAYS = 7;
const lgTelegram = log('telegram');

// Период опроса напоминаний по времени (раз в минуту) и стартовая задержка,
// чтобы пул БД успел подняться до первого прогона.
const REMINDER_INTERVAL_MS = 60_000;
const REMINDER_STARTUP_DELAY_MS = 5_000;
const REMINDER_BATCH_LIMIT = 100;

// Период проверки расписаний WORKFLOW (раз в минуту — минимальная гранулярность
// поддерживаемых интервалов «каждые N минут/часов/дней»).
const WORKFLOW_SCHEDULE_INTERVAL_MS = 60_000;

// SLA-свип (контроль пребывания в статусе) и ретраи вебхуков — раз в минуту.
const SLA_INTERVAL_MS = 60_000;
const SLA_BATCH_LIMIT = 100;
const WEBHOOK_RETRY_INTERVAL_MS = 60_000;

// Корзина: записи хранятся 30 дней с момента deleteRecord (deleted_at), затем
// зачищаются физически. Не горящая операция — раз в час достаточно.
const TRASH_RETENTION_DAYS = 30;
const TRASH_SWEEP_INTERVAL_MS = 60 * 60_000;
const TRASH_BATCH_LIMIT = 200;

// Доставка внутренних уведомлений в Telegram (см. 0108_telegram_notifications):
// не критично к задержке (в отличие от SLA/напоминаний), поэтому раз в 15с.
// Окно в сутки — не ретраить бесконечно то, что не доставилось (сеть моргнула
// один раз — попробуем ещё несколько раз в течение дня, не вечно).
const TELEGRAM_INTERVAL_MS = 15_000;
const TELEGRAM_BATCH_LIMIT = 50;
const TELEGRAM_MAX_AGE_HOURS = 24;

// Предупреждение о конце срока API-ключей (№60679): ключей единицы, а точность
// «за 7 дней» в пределах часов не важна — раз в 6 часов плюс прогон после
// старта (выкладка перезапускает процесс, и суточный таймер мог бы не дожить).
// Повторов нет: отметка expiry_notified_at ставится один раз.
const KEY_EXPIRY_INTERVAL_MS = 6 * 60 * 60_000;
const lgKeys = log('api-keys');

/**
 * Outbox-диспетчер (скелет Ф0). Опрашивает outbox с FOR UPDATE SKIP LOCKED,
 * передаёт событие обработчикам (пока — матчер сценариев-заглушка) и помечает done.
 * В Ф2 здесь будет реальный движок сценариев + pg-boss.
 */
let scheduler: Scheduler | null = null;

interface OutboxEvent {
  event_id: string;
  account_id: number;
  aggregate_type: string;
  aggregate_id: number;
  type: string;
  payload: Record<string, unknown> | null;
}

/**
 * Разобрать ОДНО задание очереди. true — работа была, имеет смысл сразу брать
 * следующее; false — очередь пуста либо задание упало (ждём следующего тика).
 */
async function processOneJob(): Promise<boolean> {
  // Multi-tenant: опрос outbox идёт через bypass-соединение (видит события ВСЕХ
  // аккаунтов — domain_events под RLS), а обработка каждого события — в контексте
  // его аккаунта (runWithAccount), чтобы app-код (dispatch/calc/сценарии-createRecord)
  // скоупился по нужному аккаунту.
  const client = await bypassConnect();
  try {
    await client.query('BEGIN');
    const job = (await client.query<OutboxEvent & { id: number }>(
      `SELECT o.id, o.event_id::text AS event_id, e.account_id, e.aggregate_type, e.aggregate_id, e.type, e.payload
       FROM outbox o JOIN domain_events e ON e.id = o.event_id
       WHERE o.status='pending' AND o.available_at <= now()
       ORDER BY o.id
       FOR UPDATE SKIP LOCKED
       LIMIT 1`
    )).rows[0];
    if (!job) { await client.query('ROLLBACK'); return false; }
    try {
      const complete = await runWithAccount(job.account_id, () => handleEvent(client, job));
      // Ошибка чтения уйдёт в failJob. После частичного выполнения фиксируем
      // прочих получателей и требуем сверки вместо повтора уже выполненных шагов.
      if (complete) await client.query("UPDATE outbox SET status='done' WHERE id=$1", [job.id]);
      else await client.query("UPDATE outbox SET status='dead', attempts=attempts+1 WHERE id=$1", [job.id]);
      await client.query('COMMIT');
      return true;
    } catch (err) {
      lgWorker.error({ err, type: job.type }, 'event failed');
      await failJob(client, job.id);
      return false;
    }
  } finally {
    client.release();
  }
}

/**
 * Тик диспетчера: разбирает очередь циклом в ОДНОМ прогоне. singleFlight не даёт
 * прогонам наслаиваться — раньше setInterval раз в секунду запускал новый поверх
 * идущего, а setImmediate(tick) плодил цепочки, и при заторе они выедали
 * bypass-пул (через него идёт вход). Ошибки ловим здесь: тик зовётся как
 * `void tick()`, и отклонённый промис стал бы необработанным.
 */
const tick = singleFlight(async (): Promise<void> => {
  try {
    const { hitLimit } = await drainQueue(() => scheduler?.state === 'running' ? processOneJob() : Promise.resolve(false));
    recordTickSuccess();
    if (hitLimit) lgWorker.warn(`очередь не разобрана за прогон (предел ${MAX_JOBS_PER_TICK}) — продолжим на следующем тике`);
  } catch (err) {
    recordTickError(err);
    lgWorker.error({ err }, 'outbox tick failed');
  }
  // Выделенный worker может запускаться и без переменной AVATEAM_PROCESS_ROLE.
  try {
    await publishHeartbeat(getWorkerHealth());
  } catch (err) {
    lgWorker.error({ err }, 'outbox heartbeat write failed');
  }
});

export async function handleEvent(_client: pg.PoolClient, job: OutboxEvent): Promise<boolean> {
  // Сначала разрешаем правила. При сбое чтения автоматизации и вебхуки ещё не запускались.
  const basePayload = job.payload ?? {};
  const wfPayload: Record<string, unknown> = {
    ...basePayload,
    recordId: basePayload.recordId ?? job.aggregate_id,
  };
  const runWorkflows = await prepareDomainEvent(job.account_id, job.type, wfPayload, job.event_id);
  const complete = await runWorkflows(false);

  // Fan-out события в исходящие вебхуки (HMAC-подпись). Best-effort: dispatchEvent
  // никогда не бросает (см. webhooks/delivery.ts), поэтому сбой доставки НЕ меняет
  // статус outbox-задания и не влияет на сценарии/уведомления выше.
  await dispatchEvent(job.account_id, job.type, {
    aggregateType: job.aggregate_type,
    aggregateId: job.aggregate_id,
    payload: job.payload ?? {},
  });

  // Метки данных: при изменении строк метки пересчитываем агрегат-зависимые
  // вычисляемые поля записи. Best-effort — сбой не валит outbox-задание (intra-record
  // calc считается синхронно в records.ts; здесь — только формулы на dataTag.*).
  if (job.type.startsWith('data_tag.entry.')) {
    const recordId = Number(basePayload.recordId ?? job.aggregate_id);
    if (Number.isInteger(recordId)) {
      try {
        await recomputeRecordCalc(recordId);
      } catch (err) {
        lgCalc.error({ err }, 'recompute failed');
      }
    }
  }
  return complete;
}

/** Встречи и обычные напоминания независимы. Вне аккаунта выбираем только номера событий календаря. */
export async function reminderTick(): Promise<void> {
  const onMeetingError = (err: unknown) => lgReminder.error({ err }, 'meeting reminder failed');
  try {
    const meetings = await bypassQuery<{ id: number; account_id: number }>(
      `SELECT e.id,e.account_id FROM calendar_events e WHERE ${MEETING_REMINDER_DUE_SQL}
       ORDER BY e.start_at,e.id LIMIT $1`, [REMINDER_BATCH_LIMIT]);
    for (const { id, account_id: account } of meetings.rows) {
      await runWithAccount(account, () => sendMeetingReminder(account, id)).catch(onMeetingError);
    }
  } catch (error) { onMeetingError(error); }
  try {
    // Cross-account опрос (bypass), обработка каждой записи — в контексте её аккаунта.
    const due = (await bypassQuery(
      `SELECT id, account_id, title, author_id
         FROM records
        WHERE data->>'reminderAt' IS NOT NULL
          AND deleted_at IS NULL
          AND CASE
            WHEN pg_input_is_valid(data->>'reminderAt', 'timestamptz')
              THEN (data->>'reminderAt')::timestamptz <= now()
            ELSE FALSE
          END
          AND data->>'reminderFiredAt' IS NULL
        ORDER BY id
        LIMIT $1`,
      [REMINDER_BATCH_LIMIT]
    )).rows as { id: number; account_id: number; title: string; author_id: number | null }[];

    let sent = 0;
    for (const rec of due) {
      // Как в slaTick: повторная проверка флага под блокировкой строки — защита от
      // гонки двух тиков (тик дольше минуты или второй инстанс = двойное напоминание).
      // Уведомление и отметка reminderFiredAt — в одной транзакции.
      const ok = await runWithAccount(rec.account_id, async (): Promise<boolean> => {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const fresh = (await client.query(
            `SELECT data->>'reminderFiredAt' AS fired FROM records WHERE id=$1 FOR UPDATE`,
            [rec.id]
          )).rows[0] as { fired: string | null } | undefined;
          if (!fresh || fresh.fired != null) { await client.query('ROLLBACK'); return false; }

          // Исполнители записи (role='assignee'); если их нет — уведомляем автора.
          const assignees = (await client.query(
            `SELECT user_id AS "userId" FROM record_assignees WHERE record_id=$1 AND role='assignee'`,
            [rec.id]
          )).rows as { userId: number }[];
          const recipients = assignees.length
            ? assignees.map((a) => a.userId)
            : (rec.author_id != null ? [rec.author_id] : []);

          await notifyMany(rec.account_id, recipients, 'reminder', t('Напоминание: «{title}»', { title: rec.title }), rec.id, client);

          await client.query(
            `UPDATE records
                SET data = jsonb_set(COALESCE(data, '{}'::jsonb), '{reminderFiredAt}', to_jsonb(now()::text), true)
              WHERE id=$1`,
            [rec.id]
          );
          await client.query('COMMIT');
          return true;
        } catch (err) {
          await client.query('ROLLBACK').catch(() => {});
          lgReminder.error({ err, recordId: rec.id }, 'record failed');
          return false;
        } finally {
          client.release();
        }
      });
      if (ok) sent += 1;
    }

    if (sent) {
      lgReminder.info(`${sent} напоминаний отправлено`);
    }
  } catch (err) {
    lgReminder.error({ err }, 'tick failed');
  }
}

interface SlaBreach {
  id: number; account_id: number; title: string; author_id: number | null; type_key: string;
  status_name: string; limit_min: number;
  /** Перенесено из Planfix: очереди у него нет — и эскалации тоже. */
  legacy: boolean;
}

/**
 * Кому сообщить о просрочке, если исполнителя нет.
 *
 * Было: автору, а у обращения из мессенджера автора нет — уведомление не
 * получал никто, хотя флаг «уже сообщили» ставился. Стало: обращение без
 * исполнителя лежит в очереди линии, и о просрочке узнаёт вся линия.
 */
async function slaFallbackRecipients(client: pg.PoolClient, rec: SlaBreach): Promise<number[]> {
  const line = rec.type_key === 'ticket' ? await lineOperators(client, rec.account_id, rec.id) : [];
  if (line.length) return line;
  if (rec.author_id != null) return [rec.author_id];
  lgSla.warn({ recordId: rec.id }, 'просрочку некому сообщить: нет исполнителя, линии и автора');
  return [];
}

function slaBreachText(rec: SlaBreach, hasAssignee: boolean): string {
  if (rec.type_key === 'ticket' && !hasAssignee) {
    return `Обращение №${rec.id} никто не взял за ${rec.limit_min} мин: «${rec.title}»`;
  }
  return `Просрочен статус «${rec.status_name}»: «${rec.title}»`;
}

/**
 * Один проход SLA-свипа. Находит записи, которые «пересидели» в статусе дольше
 * statuses.time_limit_minutes (отсчёт от records.status_since) и по которым ещё не
 * было SLA-уведомления (sla_notified_at IS NULL). Для каждой: уведомляем исполнителей
 * (или автора), ставим флаг sla_notified_at=now() (анти-дубликат) и эмитим доменное
 * событие record.sla_breached — чтобы на него могли сработать сценарии/вебхуки/workflow.
 *
 * Флаг и emit идут в одной транзакции на запись (emit пишет в outbox в той же tx).
 * Весь проход обёрнут в try/catch — сбой не должен ронять воркер. Экспортируется
 * для ручного прогона/smoke.
 *
 * Обращению без исполнителя тут же назначается срок эскалации, а в конце прохода
 * идут наступившие эскалации — руководителям (helpdesk/escalation.ts).
 */
export async function slaTick(): Promise<void> {
  try {
    // Саргируемый свип по денормализованному дедлайну (idx_records_sla_deadline) —
    // никаких вычислений по джойну в предикате. Имя статуса берём PK-джойном по строкам-просрочкам.
    // Cross-account опрос (bypass); каждая просрочка обрабатывается в контексте аккаунта.
    const due = (await bypassQuery(
      `SELECT r.id, r.account_id, r.title, r.author_id, ot.key AS type_key,
              s.name AS status_name, s.time_limit_minutes AS limit_min, (r.data ? '_planfixId') AS legacy
         FROM records r
         JOIN statuses s ON s.id = r.status_id
         JOIN object_types ot ON ot.id = r.object_type_id
        WHERE r.sla_deadline_at IS NOT NULL
          AND r.sla_paused_at IS NULL
          AND r.sla_notified_at IS NULL
          AND r.sla_deadline_at <= now()
          -- Удалённое и поставленное на удаление (влитый дубль обращения,
          -- GitLab #90) никто не ведёт — о его сроке не напоминаем.
          AND r.deleted_at IS NULL AND r.delete_requested_at IS NULL
        ORDER BY r.sla_deadline_at
        LIMIT $1`,
      [SLA_BATCH_LIMIT]
    )).rows as SlaBreach[];

    let fired = 0;
    for (const rec of due) {
      const ok = await runWithAccount(rec.account_id, async (): Promise<boolean> => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        // Повторная проверка флага под блокировкой строки — защита от гонки двух тиков.
        const fresh = (await client.query(
          'SELECT sla_notified_at FROM records WHERE id=$1 FOR UPDATE', [rec.id]
        )).rows[0] as { sla_notified_at: Date | null } | undefined;
        if (!fresh || fresh.sla_notified_at != null) { await client.query('ROLLBACK'); return false; }

        const assignees = (await client.query(
          `SELECT user_id AS "userId" FROM record_assignees WHERE record_id=$1 AND role='assignee'`,
          [rec.id]
        )).rows as { userId: number }[];
        const recipients = assignees.length
          ? assignees.map((a) => a.userId)
          : await slaFallbackRecipients(client, rec);

        await notifyMany(
          rec.account_id, recipients, 'sla', slaBreachText(rec, assignees.length > 0), rec.id, client
        );
        await client.query('UPDATE records SET sla_notified_at=now() WHERE id=$1', [rec.id]);
        // Ничьё обращение: если и через срок SLA его никто не возьмёт —
        // руководителям (helpdesk/escalation.ts, жучок №208).
        if (rec.type_key === 'ticket' && !assignees.length && !rec.legacy) {
          await scheduleEscalation(client, rec.account_id, rec.id, new Date());
        }
        await emit(client, {
          accountId: rec.account_id, aggregateType: 'record', aggregateId: rec.id,
          type: 'record.sla_breached',
          payload: { recordId: rec.id, statusName: rec.status_name, limitMinutes: rec.limit_min },
          actorId: null,
        });
        await client.query('COMMIT');
        return true;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        lgSla.error({ err, recordId: rec.id }, 'record failed');
        return false;
      } finally {
        client.release();
      }
      });
      if (ok) fired += 1;
    }

    if (fired) {
      lgSla.info(`${fired} просрочек по статусу отмечено`);
    }
  } catch (err) {
    lgSla.error({ err }, 'tick failed');
  }
  // Эскалации — тем же проходом: срок эскалации ставит именно этот свип.
  await escalationTick().catch((err) => lgSla.error({ err }, 'escalation tick failed'));
  await slaAttentionTick().catch((err) => lgSla.error({ err }, 'SLA attention tick failed'));
}

// Письмо с задержкой отправки должно уйти вскоре после её конца: раз в 15 секунд
// давало до 15 лишних секунд сверх задержки. Запрос дешёвый — частичный индекс
// idx_email_outbox_due по одним «Исходящим».
const MAIL_OUTBOX_INTERVAL_MS = 5_000;
const MAIL_OUTBOX_BATCH = 5;

/**
 * Отправка «Исходящих»: cross-account опрос (bypass), каждое письмо шлётся в
 * контексте своего аккаунта. Ошибки конкретного письма пишет sendQueuedMessage
 * (ретраи с паузой), сбой самого тика не роняет воркер.
 *
 * singleFlight: прогоны не копятся — опрос идёт через bypass-пул, а через него
 * же идёт вход. Письма прогона уходят параллельно: одно медленное (вложения
 * через Graph, до минуты на файл) не держит остальные. Дважды одно письмо не
 * уйдёт — его забирает отметка send_claimed_at (claimForSend).
 */
export const mailOutboxTick = singleFlight(async (): Promise<void> => {
  try {
    const due = (await bypassQuery(DUE_OUTBOX_SQL, [MAIL_OUTBOX_BATCH])).rows as { id: number; account_id: number }[];
    const results = await Promise.allSettled(
      due.map((m) => runWithAccount(m.account_id, () => sendQueuedMessage(Number(m.id)))),
    );
    results.forEach((r, i) => {
      if (r.status === 'rejected') lgMailOut.error({ err: r.reason, messageId: due[i]!.id }, 'письмо из очереди не обработано');
    });
    if (due.length) lgMailOut.info(`обработано писем из очереди: ${due.length}`);
  } catch (err) {
    lgMailOut.error({ err }, 'tick failed');
  }
});

/**
 * Физическая зачистка Корзины: записи, помеченные deleted_at дольше
 * TRASH_RETENTION_DAYS назад, удаляются насовсем — восстановить их к этому
 * моменту уже нельзя (deleteRecord/restoreRecord в records.ts — единственные
 * два места, что трогают deleted_at до сих пор).
 *
 * Перед DELETE обнуляем входящие self-FK ссылки (project_id/counterparty_id/
 * parent_id других записей на эту) — таблица records объявляет эти колонки без
 * ON DELETE, поэтому без обнуления упрёмся в RESTRICT на первой же ссылающейся
 * записи. Это ровно то, что раньше делал deleteRecord перед физическим DELETE.
 *
 * Cross-account опрос (bypass), как и slaTick; сама зачистка — в контексте
 * аккаунта записи. Best-effort: ни одна ошибка не должна ронять воркер.
 */
export async function sweepDeletedRecords(): Promise<void> {
  try {
    const due = (await bypassQuery(
      `SELECT r.id, r.account_id FROM records r
        WHERE r.deleted_at IS NOT NULL AND r.deleted_at <= now() - make_interval(days => $1::int)
          AND ${projectRecordScopeSql('NULL')}
        ORDER BY r.deleted_at
        LIMIT $2`,
      [TRASH_RETENTION_DAYS, TRASH_BATCH_LIMIT]
    )).rows as { id: number; account_id: number }[];

    let purged = 0;
    for (const rec of due) {
      const outcome = await runWithAccount(rec.account_id, async (): Promise<{ deleted: boolean; recordingKeys: string[] }> => {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          // Закрытая запись остаётся хранителем прав её досок и потомков.
          // Физическое удаление и обнуление связей раскрыло бы их содержимое.
          const safe = await client.query(`SELECT r.id FROM records r
            WHERE r.id=$1 AND r.deleted_at <= now()-make_interval(days=>$2::int)
              AND ${projectRecordScopeSql('NULL')} FOR UPDATE`, [rec.id, TRASH_RETENTION_DAYS]);
          if (!safe.rows.length) {
            await client.query('ROLLBACK');
            return { deleted: false, recordingKeys: [] };
          }
          // Доска проекта отвязывается, а не гибнет вместе с ним. boards.project_id
          // объявлен ON DELETE CASCADE, и без этой строки удаление проекта уносило
          // доску, её колонки, итоги спринта и ВСЕ размещения карточек — тихо, через
          // тридцать дней после того, как человек нажал «удалить». Проверено на
          // песочнице: доска, колонка и размещение исчезали, карточки оставались
          // нигде. Доска без проекта — состояние законное (project_id nullable, так
          // живёт доска «Разработка — спринт 1»), поэтому обнуляем ссылку, как это
          // уже делается для project_id/counterparty_id/parent_id соседних записей.
          await client.query('UPDATE boards SET project_id=NULL WHERE project_id=$1', [rec.id]);
          await client.query('UPDATE records SET project_id=NULL WHERE project_id=$1', [rec.id]);
          await client.query('UPDATE records SET counterparty_id=NULL WHERE counterparty_id=$1', [rec.id]);
          await client.query('UPDATE records SET parent_id=NULL WHERE parent_id=$1', [rec.id]);
          // Собираем storage_key записей разговоров до каскадного DELETE (152-ФЗ, #299),
          // чтобы после COMMIT освободить файлы на диске через dropUnreferenced.
          const recordingKeys = (await client.query<{ storageKey: string }>(
            `SELECT p.storage_key AS "storageKey"
               FROM phone_call_recordings p
               JOIN record_actions a ON a.id = p.action_id
              WHERE a.record_id = $1 AND p.storage_key IS NOT NULL`,
            [rec.id],
          )).rows.map((row) => row.storageKey);
          // Повторная проверка deleted_at — на случай, если запись успели
          // восстановить между выборкой due и этой транзакцией.
          const res = await client.query('DELETE FROM records WHERE id=$1 AND deleted_at IS NOT NULL', [rec.id]);
          await client.query('COMMIT');
          return { deleted: (res.rowCount ?? 0) > 0, recordingKeys };
        } catch (err) {
          await client.query('ROLLBACK').catch(() => {});
          lgTrash.error({ err, recordId: rec.id }, 'purge failed');
          return { deleted: false, recordingKeys: [] };
        } finally {
          client.release();
        }
      });
      if (outcome.deleted) {
        purged += 1;
        if (outcome.recordingKeys.length > 0) {
          await dropUnreferenced(outcome.recordingKeys);
        }
      }
    }

    if (purged) lgTrash.info(`${purged} записей физически удалено из Корзины (>${TRASH_RETENTION_DAYS} дней)`);
  } catch (err) {
    lgTrash.error({ err }, 'sweep failed');
  }
}

/**
 * Доставка ожидающих внутренних уведомлений в Telegram (notifications.telegram_sent_at
 * IS NULL — их notify()/notifyMany() оставляют только адресатам с привязанным
 * telegram_chat_id, см. notifications.ts). ОТДЕЛЬНО от транзакции, которая эти
 * уведомления создала — иначе HTTP к Bot API (таймаут 10с) держал бы её открытой.
 *
 * Без TELEGRAM_BOT_TOKEN тик не делает вообще ничего — ни одного запроса к БД,
 * не только к Bot API (sendTelegram сам это тоже проверяет, но незачем гонять
 * SQL впустую на каждый инстанс без настроенного бота).
 *
 * telegram_sent_at ставится ТОЛЬКО после успешной отправки и ТОЛЬКО если он
 * ещё NULL (WHERE в UPDATE) — это и есть дедупликация: строка уходит в
 * Telegram не более одного раза, сколько бы раз воркер её ни увидел.
 */
export async function telegramNotifyTick(): Promise<void> {
  if (!process.env.TELEGRAM_BOT_TOKEN) return;
  try {
    const pending = (await bypassQuery(
      `SELECT n.id, n.account_id AS "accountId", n.user_id AS "userId"
         FROM notifications n
         JOIN users u ON u.id = n.user_id
         LEFT JOIN records r ON r.id=n.record_id AND r.account_id=n.account_id
        WHERE n.telegram_sent_at IS NULL
          AND u.status='active'
          AND u.telegram_chat_id IS NOT NULL
          AND (n.record_id IS NULL OR (r.id IS NOT NULL AND ${projectRecordScopeSql('n.user_id')}))
          AND n.created_at > now() - make_interval(hours => $1::int)
        ORDER BY n.id
        LIMIT $2`,
      [TELEGRAM_MAX_AGE_HOURS, TELEGRAM_BATCH_LIMIT]
    )).rows as { id: number; accountId: number; userId: number }[];

    let sent = 0;
    for (const n of pending) {
      // Доступ мог быть отозван после создания уведомления. Проверяем его
      // в аккаунте получателя непосредственно перед внешней доставкой.
      const visible = await runWithAccount(n.accountId, () => runWithPermissionRole(n.userId, async () => {
        const notification = (await pool.query(
          `SELECT n.text, n.type, n.record_id AS "recordId", u.telegram_chat_id AS "chatId",
                  u.role, u.is_staff AS "isStaff"
             FROM notifications n JOIN users u ON u.id=n.user_id AND u.account_id=n.account_id
             LEFT JOIN records r ON r.id=n.record_id
            WHERE n.id=$1 AND n.telegram_sent_at IS NULL AND u.status='active'
              AND u.telegram_chat_id IS NOT NULL
              AND (n.record_id IS NULL OR (r.id IS NOT NULL AND ${projectRecordScopeSql('n.user_id')}))`,
          [n.id],
        )).rows[0] as { text: string; type: string; recordId: number | null; chatId: string; role: import('./auth/sessions.js').Role; isStaff: boolean } | undefined;
        if (!notification) return undefined;
        const prefs = await getPrefs(n.userId);
        if (prefs.mutedTypes.includes(notification.type) || prefs.channels[notification.type]?.telegram === false) return undefined;
        if (notification.recordId != null && !(await recordVisibleTo(notification.recordId, {
          userId: n.userId, role: notification.role, isStaff: notification.isStaff,
        }))) return undefined;
        return notification;
      })).catch((err: unknown) => {
        // Блокировка пользователя между выборкой и отправкой отменяет только
        // это уведомление; прочие ошибки сохраняют очередь для повторной попытки.
        if ((err as { status?: number }).status === 403) return undefined;
        throw err;
      });
      if (!visible) {
        await bypassQuery('UPDATE notifications SET telegram_sent_at=now() WHERE id=$1 AND account_id=$2 AND telegram_sent_at IS NULL', [n.id, n.accountId]);
        continue;
      }
      const ok = await sendTelegram(visible.chatId, visible.text);
      if (!ok) continue; // оставляем NULL — следующий тик попробует снова
      const res = await bypassQuery(
        'UPDATE notifications SET telegram_sent_at = now() WHERE id=$1 AND telegram_sent_at IS NULL',
        [n.id]
      );
      if ((res.rowCount ?? 0) > 0) sent += 1;
    }
    if (sent) lgTelegram.info(`${sent} уведомлений отправлено в Telegram`);
  } catch (err) {
    lgTelegram.error({ err }, 'tick failed');
  }
}

export function startWorker(intervalMs = 1000): Stoppable {
  if (scheduler && scheduler.state !== 'stopped') return scheduler;
  scheduler = createScheduler((err) => lgWorker.error({ err }, 'background task failed'));
  markWorkerStarted();
  scheduler.every(() => tick(), intervalMs);
  lgWorker.info('outbox dispatcher started');

  // Короткие DB-снимки читает API, а сеть календарей обслуживает один фоновый тик.
  // Возвращаем реальный Promise, чтобы stopWorker дождался выданного lease.
  scheduler.every(() => calendarSyncTick(), 2_000);

  // Цикл напоминаний по времени: раз в минуту + один прогон вскоре после старта
  // (с задержкой, чтобы БД успела подняться). Ошибки не роняют процесс.
  scheduler.every(() => {
    return reminderTick().catch((err) => lgReminder.error({ err }, 'reminder loop tick failed'));
  }, REMINDER_INTERVAL_MS);
  scheduler.after(() => {
    return reminderTick().catch((err) => lgReminder.error({ err }, 'reminder loop tick failed'));
  }, REMINDER_STARTUP_DELAY_MS);
  lgReminder.info('time-based reminder loop started');

  // Планировщик WORKFLOW: раз в минуту проверяем schedule-автоматизации и
  // запускаем те, у которых наступил интервал (см. workflows/triggers.tickSchedules).
  // Best-effort: tickSchedules сам ловит ошибки, дополнительный catch — на всякий случай.
  scheduler.every(() => {
    return tickSchedules().catch((err) => lgWorkflow.error({ err }, 'schedule tick failed'));
  }, WORKFLOW_SCHEDULE_INTERVAL_MS);
  lgWorkflow.info('schedule loop started');

  // SLA-свип: раз в минуту + прогон вскоре после старта. slaTick сам ловит ошибки.
  scheduler.every(() => {
    return slaTick().catch((err) => lgSla.error({ err }, 'sla loop tick failed'));
  }, SLA_INTERVAL_MS);
  scheduler.after(() => {
    return slaTick().catch((err) => lgSla.error({ err }, 'sla loop tick failed'));
  }, REMINDER_STARTUP_DELAY_MS);
  lgSla.info('status SLA loop started');

  // SLA по серьёзности задач разработки (P0/P1): напоминание за 24 ч и просрочка (#333).
  registerSeveritySlaLoop(scheduler, bypassQuery, REMINDER_STARTUP_DELAY_MS);
  // Предупреждения ответственным о релизах под угрозой срыва срока (#431).
  registerReleaseRiskLoop(scheduler, bypassQuery, REMINDER_STARTUP_DELAY_MS);
  // Проверка актуальности статей базы знаний и напоминания владельцам (#309).
  registerKbFreshnessLoop(scheduler, bypassQuery, REMINDER_STARTUP_DELAY_MS);

  // Ретраи исходящих вебхуков (экспоненциальный backoff): раз в минуту.
  // tickWebhookRetries не бросает (best-effort), дополнительный catch — страховка.
  scheduler.every(() => {
    return tickWebhookRetries().catch((err) => lgWebhook.error({ err }, 'retry tick failed'));
  }, WEBHOOK_RETRY_INTERVAL_MS);

  // Договоры и счета из 1С: раз в час + прогон после старта. Без ONEC_* молча пропускаем.
  const onecSync = () => import('./integrations/onec-sync.js')
    .then((m) => m.syncOnecDocuments())
    .catch((err) => lgOnec.warn({ err: err instanceof Error ? err.message : err }, '1c sync failed'));
  scheduler.every(() => onecSync(), ONEC_SYNC_INTERVAL_MS);
  scheduler.after(() => onecSync(), ONEC_STARTUP_DELAY_MS);
  lgOnec.info('1c sync loop started');

  // Записи разговоров: запись в АТС появляется не сразу после звонка, а сеть
  // сбоит — отложенные попытки и звонки без строки добирает этот прогон.
  const callRecordings = () => Promise.all([import('./channels/call-recordings.js'), import('./primary-account.js')])
    // Сначала уточнение: признак «запись велась» мог прийти только из call_info.
    .then(async ([m, a]) => {
      const enrichment = await import('./channels/rostelecom-enrichment.js');
      await a.inPrimaryAccount(() => enrichment.retryUnavailableRostelecomCalls());
      return a.inPrimaryAccount(() => m.processDueCallRecordings());
    })
    .catch((err) => lgWorker.warn({ err: err instanceof Error ? err.message : err }, 'call recordings tick failed'));
  scheduler.every(() => callRecordings(), CALL_RECORDINGS_INTERVAL_MS);
  lgWebhook.info('retry loop started');

  // Планировщики: автосоздание записей по расписанию (раз в минуту + прогон после старта).
  scheduler.every(() => {
    return tickPlanners().catch((err) => lgPlanners.error({ err }, 'scheduler tick failed'));
  }, SLA_INTERVAL_MS);
  scheduler.after(() => {
    return tickPlanners().catch((err) => lgPlanners.error({ err }, 'scheduler tick failed'));
  }, REMINDER_STARTUP_DELAY_MS);
  lgPlanners.info('scheduler loop started');

  // Рассылка отчётов: тот же ритм, что и у планировщиков — минута достаточно
  // мелкий шаг для расписаний в днях/неделях.
  scheduler.every(() => {
    return tickReportSubscriptions().catch((err) => lgReportSubs.error({ err }, 'subscription tick failed'));
  }, SLA_INTERVAL_MS);
  scheduler.after(() => {
    return tickReportSubscriptions().catch((err) => lgReportSubs.error({ err }, 'subscription tick failed'));
  }, REMINDER_STARTUP_DELAY_MS);
  lgReportSubs.info('report subscriptions loop started');

  // Очередь исходящей почты: каждые 5 секунд + прогон вскоре после старта.
  scheduler.every(() => {
    return mailOutboxTick().catch((err) => lgMailOut.error({ err }, 'mail outbox tick failed'));
  }, MAIL_OUTBOX_INTERVAL_MS);
  scheduler.after(() => {
    return mailOutboxTick().catch((err) => lgMailOut.error({ err }, 'mail outbox tick failed'));
  }, REMINDER_STARTUP_DELAY_MS);
  lgMailOut.info('mail outbox loop started');

  // Зачистка Корзины и просроченных записей разговоров (152-ФЗ, #299): раз в час +
  // прогон вскоре после старта. Не горящая операция (в отличие от SLA/напоминаний).
  const trashAndRetentionSweep = async (): Promise<void> => {
    await sweepDeletedRecords().catch((err) => lgTrash.error({ err }, 'trash sweep tick failed'));
    await purgeExpiredCallRecordings(100, { db: { query: bypassQuery } })
      .then(({ deleted, filesRemoved }) => {
        if (deleted) lgTrash.info({ deleted, filesRemoved }, 'просроченные записи разговоров зачищены');
      })
      .catch((err) => lgTrash.error({ err }, 'call recordings retention purge failed'));
    // Авто-архив выполненных и авто-отмена залежавшихся карточек на досках (#159).
    await runBoardStaleAutomationSweep({ queryAllAccounts: bypassQuery })
      .then(({ archived, cancelled }) => {
        if (archived || cancelled) {
          lgWorker.info({ archived, cancelled }, 'автоматизация залежавшихся карточек досок выполнена');
        }
      })
      .catch((err) => lgWorker.error({ err }, 'board stale automation sweep failed'));
  };
  scheduler.every(trashAndRetentionSweep, TRASH_SWEEP_INTERVAL_MS);
  scheduler.after(trashAndRetentionSweep, REMINDER_STARTUP_DELAY_MS);
  lgTrash.info('trash sweep loop started');

  // Отметки о принятых событиях ботов: повтор доставки у платформ — часы, неделя
  // с запасом. Без уборки таблица росла бы на строку с каждым сообщением клиента.
  scheduler.every(() => {
    return purgeSeenEvents(BOT_EVENTS_RETENTION_DAYS)
      .then((n) => { if (n) lgTrash.info(`${n} отметок о событиях ботов удалено (>${BOT_EVENTS_RETENTION_DAYS} дн.)`); })
      .catch((err) => lgTrash.error({ err }, 'bot events purge failed'));
  }, TRASH_SWEEP_INTERVAL_MS);

  // Журнал приложения в базе логов: записи старше срока хранения — раз в сутки
  // и вскоре после старта. Без DATABASE_URL_LOGS прогон сразу выходит.
  const appLogsSweep = (): Promise<void> => {
    return sweepAppLogs().then((n) => { if (n) lgTrash.info(`${n} записей журнала приложения удалено по сроку хранения`); });
  };
  scheduler.every(appLogsSweep, APP_LOGS_SWEEP_INTERVAL_MS).unref();
  scheduler.after(appLogsSweep, APP_LOGS_SWEEP_STARTUP_DELAY_MS).unref();

  // Доставка в Telegram: раз в 15с (best-effort, не критично к задержке) +
  // прогон вскоре после старта. Без TELEGRAM_BOT_TOKEN тик сразу выходит.
  scheduler.every(() => {
    return telegramNotifyTick().catch((err) => lgTelegram.error({ err }, 'telegram loop tick failed'));
  }, TELEGRAM_INTERVAL_MS);
  scheduler.after(() => {
    return telegramNotifyTick().catch((err) => lgTelegram.error({ err }, 'telegram loop tick failed'));
  }, REMINDER_STARTUP_DELAY_MS);
  lgTelegram.info('telegram delivery loop started');

  scheduler.every(() => {
    return keyExpiryTick().catch((err) => lgKeys.error({ err }, 'key expiry loop tick failed'));
  }, KEY_EXPIRY_INTERVAL_MS);
  scheduler.after(() => {
    return keyExpiryTick().catch((err) => lgKeys.error({ err }, 'key expiry loop tick failed'));
  }, REMINDER_STARTUP_DELAY_MS);
  lgKeys.info('api key expiry loop started');

  const crmTick = singleFlight(() => tickCrmLifecycle());
  scheduler.every(() => {
    return crmTick().catch((err) => lgWorker.error({ err }, 'CRM lifecycle tick failed'));
  }, 60 * 60_000);
  scheduler.after(() => {
    return crmTick().catch((err) => lgWorker.error({ err }, 'CRM lifecycle startup failed'));
  }, REMINDER_STARTUP_DELAY_MS);

  const emailTick = singleFlight(() => notificationEmailTick(async () =>
    (await bypassQuery<{ accountId: number; userId: number }>(EMAIL_RECIPIENTS_SQL)).rows));
  scheduler.every(() => emailTick().catch((err) => lgWorker.error({ err }, 'notification email tick failed')), 60_000);

  const digestTick = singleFlight(() => notificationDigestTick());
  scheduler.every(() => {
    return digestTick().catch((err) => lgTelegram.error({ err }, 'notification digest tick failed'));
  }, 60_000);
  scheduler.after(() => {
    return digestTick().catch((err) => lgTelegram.error({ err }, 'notification digest startup failed'));
  }, REMINDER_STARTUP_DELAY_MS);

  // Журнал вебхука Git: необработанные события — повтор раз в минуту (git/events.ts).
  const gitRetry = () => Promise.all([import('./git/events.js'), import('./git/dispatch.js')])
    .then(([ev, d]) => ev.retryPendingEvents(d.handleGitEvent))
    .catch((err) => lgWorker.error({ err }, 'git events retry tick failed'));
  scheduler.every(() => gitRetry(), SLA_INTERVAL_MS);

  // Файлы клиентов из мессенджеров → вложения обращений (channels/bots/files.ts).
  scheduler.every(() => {
    return channelFilesTick().catch((err) => lgTelegram.error({ err }, 'channel files tick failed'));
  }, CHANNEL_FILES_INTERVAL_MS);
  return scheduler;
}

export function stopWorker(): Promise<void> {
  return scheduler?.stop() ?? Promise.resolve();
}
