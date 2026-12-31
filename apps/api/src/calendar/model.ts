import { pool, tx, type Db } from '../db.js';
import { emit } from '../events.js';
import { logTrashAction } from '../records-trash-log.js';
import { nextOutcomeHash, type MeetingDetailsInput } from './meeting-details.js';
import { CalendarEventCache } from './event-cache.js';
import { readScopeOf } from '../dev/project-access.js';
import { validateMeetingCrm, syncMeetingCrm, assertMayDeleteMeeting, meetingFieldPolicy, type MeetingFieldPolicy } from '../crm/meetings.js';
import { accountId, getObjectTypeByKey } from '../metamodel.js';
import { type Viewer, recordReadScopeSql, recordVisibleTo } from '../records.js';
import { resolveTaskViewScope, taskViewScopeSql, type TaskViewOptions } from '../task-view-scope.js';
import { getCalendarProvider, isCalendarConfigured, type CalendarAccountRef } from './provider.js';
import { encryptSecret } from '../security/crypto.js';
import { log } from '../logger.js';
import { userTimezone } from '../user-timezone.js';
import { containsPattern } from '../sql-like.js';
import { isDateOnlyDue } from '../record-dates.js';
import { allDayContainer, localizeAllDay } from './all-day.js';
import { additionalMeetings, type MeetingDates, type MeetingRepeat } from './meeting-series.js';
import { overlapsWindow, projectExternalEvents } from './external-projection.js';
import { normalizeSnapshotWindow, readExternalSnapshot } from './snapshot-store.js';

export { overlapsWindow } from './external-projection.js';

const lg = log('calendar');
const externalEventCache = new CalendarEventCache();

// Модуль «Календарь»: единое окно событий = МОИ ЗАДАЧИ (records типа task с
// due_at в окне под RBAC) + ВСТРЕЧИ (внутренние calendar_events) + ВНЕШНИЕ
// КАЛЕНДАРИ (активные подключения пользователя через provider.ts).
//
// RBAC: задачи по умолчанию назначены пользователю именно как исполнителю;
// admin/owner явно переключаются на все задачи или одного сотрудника. Встречи и
// внешние подключения личные — скоупятся owner_user_id / user_id. Весь SQL
// параметризован; accountId берётся из метамодели.

// ─── Контракт (camelCase в JSON; совпадает с apps/web/src/api.ts) ─────────────

export type CalendarProviderKind = 'google' | 'yandex' | 'caldav' | 'ics' | 'outlook';

export interface CalendarAccount {
  id: number;
  provider: CalendarProviderKind;
  name: string;
  color: string;
  active: boolean;
  /** Когда подключение в последний раз опрашивалось успешно. */
  lastSyncAt: string | null;
  /** Причина последнего отказа; null — синхронизация в порядке. */
  lastError: string | null;
  /**
   * Может ли подключение реально ходить за событиями. false — подключение
   * заведено, но кредов нет (например, Google без токенов): событий не будет,
   * и «Синхронизирован» тут писать нельзя.
   */
  configured?: boolean;
}

export type CalendarEventSource = 'task' | 'meeting' | 'external';

export interface CalendarEvent {
  id: string; // 'task:N' | 'meeting:N' | 'ext:N'
  source: CalendarEventSource;
  title: string;
  startAt: string;
  endAt: string | null;
  allDay: boolean;
  location: string | null;
  color: string | null;
  recordId: number | null;
  calendarAccountId: number | null;
  crmRecordId?: number | null;
  canEdit?: boolean;
  readOnlyFields?: Array<'location' | 'allDay'>;
}

export interface CalendarEventInput extends MeetingDetailsInput {
  recordId?: number | null;
  participantIds?: number[];
  title: string;
  startAt: string;
  endAt?: string | null;
  allDay?: boolean;
  location?: string | null;
}

export interface CalendarAccountInput {
  provider: CalendarProviderKind;
  name: string;
  color?: string;
  url?: string; // для caldav/ics/yandex
  email?: string; // для google/yandex
  username?: string; // CalDAV/ICS Basic-логин
  password?: string; // CalDAV/ICS Basic-пароль
}

export interface CalendarAccountPatch {
  name?: string;
  color?: string;
  active?: boolean;
}

export type CalendarScope = 'mine' | 'team' | 'all';

// ─── Константы ────────────────────────────────────────────────────────────────

const DEFAULT_ACCOUNT_COLOR = '#3d85c6';
// Цвет события-задачи без цвета статуса и цвет внутренней встречи.
const TASK_FALLBACK_COLOR = '#999999';
const MEETING_COLOR = '#6aa84f';
const TASK_OBJECT_TYPE_KEY = 'task';
const DAY_MS = 86_400_000;

// Ключи config, в которых лежат чувствительные секреты внешних календарей:
// Google OAuth-токены (access/refresh) и Basic-Auth пароль CalDAV/ICS. Их
// шифруем перед записью в БД (AES-256-GCM, формат enc:v1:…) и расшифровываем
// в момент использования — в readGoogleConfig/readCalDavConfig/readIcsConfig.
// Наружу через API (listAccounts/getAccount) config не отдаётся вовсе.
const SECRET_CONFIG_KEYS = ['access_token', 'refresh_token', 'password'] as const;

/**
 * Возвращает копию config с зашифрованными секретными полями (см. SECRET_CONFIG_KEYS);
 * несекретные поля (url/email/username/expiry/calendar_id/…) остаются как есть.
 * Пустые значения не шифруются (encryptSecret('') → '').
 */
function encryptConfigSecrets(config: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...config };
  for (const key of SECRET_CONFIG_KEYS) {
    const val = out[key];
    if (typeof val === 'string' && val.length > 0) out[key] = encryptSecret(val);
  }
  return out;
}

// ─── Внешние подключения (calendar_accounts) ──────────────────────────────────

/** Подключённые внешние календари текущего пользователя (его user_id). */
/*
 * Список подключений — с честной отметкой «подключение не завершено».
 *
 * Google-календарь показывался как «Синхронизирован», хотя в config лежал
 * только адрес почты: токенов нет, события не приходят, а рядом в интерфейсе
 * висела подсказка «интеграция не настроена». Спрашиваем сам провайдер, может
 * ли он работать с этим config, и отдаём это фронту.
 */
export async function listAccounts(viewer: Viewer): Promise<CalendarAccount[]> {
  const acc = await accountId();
  const rows = (await pool.query(
    `SELECT id, provider, name, color, active, config,
            last_sync_at AS "lastSyncAt", last_error AS "lastError"
       FROM calendar_accounts
      WHERE account_id = $1 AND user_id = $2
      ORDER BY id`,
    [acc, viewer.userId]
  )).rows as Array<AccountRow & { config: unknown }>;
  return rows.map((row) => ({
    ...toAccount(row),
    configured: isCalendarConfigured({
      id: row.id,
      provider: row.provider,
      color: row.color,
      config: (row.config ?? {}) as Record<string, unknown>,
    }),
  }));
}

/** Подключить внешний календарь. config хранит url/email из ввода. */
export async function connectAccount(viewer: Viewer, input: CalendarAccountInput): Promise<CalendarAccount> {
  const acc = await accountId();
  const config: Record<string, string> = {};
  if (input.url && input.url.trim().length > 0) config.url = input.url.trim();
  if (input.email && input.email.trim().length > 0) config.email = input.email.trim();
  if (input.username && input.username.trim().length > 0) config.username = input.username.trim();
  if (input.password && input.password.length > 0) config.password = input.password;

  const row = (await pool.query(
    `INSERT INTO calendar_accounts (account_id, user_id, provider, name, color, config)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)
     RETURNING id, provider, name, color, active,
               last_sync_at AS "lastSyncAt", last_error AS "lastError"`,
    [acc, viewer.userId, input.provider, input.name,
     input.color && input.color.trim().length > 0 ? input.color.trim() : DEFAULT_ACCOUNT_COLOR,
     JSON.stringify(encryptConfigSecrets(config))]
  )).rows[0] as AccountRow;
  return toAccount(row);
}

/**
 * Создать подключение с произвольным config (используется OAuth-callback'ом для
 * сохранения Google-токенов). config может содержать секреты — наружу через
 * listAccounts/getAccount он не отдаётся.
 */
export async function createAccountWithConfig(
  viewer: Viewer,
  params: { provider: CalendarProviderKind; name: string; color?: string; config: Record<string, unknown> }
): Promise<CalendarAccount> {
  const acc = await accountId();
  const row = (await pool.query(
    `INSERT INTO calendar_accounts (account_id, user_id, provider, name, color, config)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)
     RETURNING id, provider, name, color, active,
               last_sync_at AS "lastSyncAt", last_error AS "lastError"`,
    [acc, viewer.userId, params.provider, params.name,
     params.color && params.color.trim().length > 0 ? params.color.trim() : DEFAULT_ACCOUNT_COLOR,
     JSON.stringify(encryptConfigSecrets(params.config))]
  )).rows[0] as AccountRow;
  return toAccount(row);
}

/**
 * Создать или переподключить внешний календарь с произвольным config (OAuth-callback).
 * При наличии реального matchEmail в транзакции обновляет существующее подключение того же
 * пользователя и провайдера (токены, active=true, last_error=NULL, sync_revision+1),
 * сохраняя его название и цвет и сбрасывая устаревшие снимки.
 */
export async function upsertAccountWithConfig(
  viewer: Viewer,
  params: {
    provider: CalendarProviderKind;
    name: string;
    color?: string;
    config: Record<string, unknown>;
    matchEmail?: string | null;
  }
): Promise<CalendarAccount> {
  const acc = await accountId();
  const encrypted = JSON.stringify(encryptConfigSecrets(params.config));
  const normalizedEmail = typeof params.matchEmail === 'string' ? params.matchEmail.trim() : '';
  const matchEmail = normalizedEmail.includes('@') ? normalizedEmail : null;
  const row = await tx(async (db) => {
    if (matchEmail) {
      const existing = (await db.query(
        `SELECT id FROM calendar_accounts
          WHERE account_id = $1 AND user_id = $2 AND provider = $3
            AND lower(btrim(config->>'email')) = lower($4)
          ORDER BY active DESC, id ASC
          LIMIT 1 FOR UPDATE`,
        [acc, viewer.userId, params.provider, matchEmail],
      )).rows[0] as { id: number } | undefined;
      if (existing) {
        const updated = (await db.query(
          `UPDATE calendar_accounts
              SET config = (config || $4::jsonb) || CASE
                    WHEN NULLIF(btrim(config->>'calendar_id'), '') IS NOT NULL
                      THEN jsonb_build_object('calendar_id', COALESCE(config->'calendar_id', ($4::jsonb)->'calendar_id'))
                    ELSE '{}'::jsonb
                  END,
                  active = true,
                  last_error = NULL,
                  sync_revision = sync_revision + 1
            WHERE account_id = $1 AND user_id = $2 AND id = $3
            RETURNING id, provider, name, color, active,
                      last_sync_at AS "lastSyncAt", last_error AS "lastError", sync_revision`,
          [acc, viewer.userId, existing.id, encrypted],
        )).rows[0] as (AccountRow & { sync_revision: number }) | undefined;
        if (updated) {
          await db.query(
            `DELETE FROM calendar_external_snapshots
              WHERE account_id = $1 AND user_id = $2 AND calendar_account_id = $3 AND source_revision <> $4`,
            [acc, viewer.userId, existing.id, updated.sync_revision],
          );
          return updated;
        }
      }
    }
    return (await db.query(
      `INSERT INTO calendar_accounts (account_id, user_id, provider, name, color, config)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)
       RETURNING id, provider, name, color, active,
                 last_sync_at AS "lastSyncAt", last_error AS "lastError"`,
      [acc, viewer.userId, params.provider, params.name,
       params.color && params.color.trim().length > 0 ? params.color.trim() : DEFAULT_ACCOUNT_COLOR,
       encrypted],
    )).rows[0] as AccountRow;
  });
  return toAccount(row);
}

/** Обновить подключение (имя/цвет/активность). Скоуп — владелец. */
export async function updateAccount(
  viewer: Viewer, id: number, patch: CalendarAccountPatch
): Promise<CalendarAccount> {
  const acc = await accountId();
  const sets: string[] = [];
  const vals: unknown[] = [];
  if (patch.name !== undefined) sets.push(`name = $${vals.push(patch.name)}`);
  if (patch.color !== undefined) sets.push(`color = $${vals.push(patch.color)}`);
  if (patch.active !== undefined) {
    const activeParam = vals.push(patch.active);
    sets.push(`sync_revision = sync_revision + CASE WHEN active IS DISTINCT FROM $${activeParam}::boolean THEN 1 ELSE 0 END`);
    sets.push(`active = $${activeParam}`);
  }
  if (sets.length === 0) {
    const current = await getAccount(viewer, id);
    if (!current) throw Object.assign(new Error('Календарь не найден'), { status: 404 });
    return current;
  }
  vals.push(acc, viewer.userId, id);
  const row = await tx(async (db) => {
    const updated = (await db.query(
      `UPDATE calendar_accounts SET ${sets.join(', ')}
        WHERE account_id = $${vals.length - 2} AND user_id = $${vals.length - 1} AND id = $${vals.length}
        RETURNING id, provider, name, color, active,
                 last_sync_at AS "lastSyncAt", last_error AS "lastError", sync_revision`,
      vals,
    )).rows[0] as (AccountRow & { sync_revision: number }) | undefined;
    if (updated && patch.active !== undefined) {
      await db.query(
        `DELETE FROM calendar_external_snapshots
          WHERE account_id = $1 AND user_id = $2 AND calendar_account_id = $3 AND source_revision <> $4`,
        [acc, viewer.userId, id, updated.sync_revision],
      );
    }
    return updated;
  });
  if (!row) throw Object.assign(new Error('Календарь не найден'), { status: 404 });
  return toAccount(row);
}

/** Удалить подключение (каскадом уйдёт кэш его событий). Скоуп — владелец. */
export async function deleteAccount(viewer: Viewer, id: number): Promise<{ ok: true }> {
  const acc = await accountId();
  const res = await pool.query(
    `DELETE FROM calendar_accounts WHERE account_id = $1 AND user_id = $2 AND id = $3`,
    [acc, viewer.userId, id]
  );
  if (!res.rowCount) throw Object.assign(new Error('Календарь не найден'), { status: 404 });
  return { ok: true };
}

/** Прочитать одно подключение владельца (для updateAccount без изменений). */
async function getAccount(viewer: Viewer, id: number): Promise<CalendarAccount | null> {
  const acc = await accountId();
  const row = (await pool.query(
    `SELECT id, provider, name, color, active,
            last_sync_at AS "lastSyncAt", last_error AS "lastError"
       FROM calendar_accounts WHERE account_id = $1 AND user_id = $2 AND id = $3`,
    [acc, viewer.userId, id]
  )).rows[0] as AccountRow | undefined;
  return row ? toAccount(row) : null;
}

interface AccountRow {
  id: number;
  provider: CalendarProviderKind;
  name: string;
  color: string;
  active: boolean;
  lastSyncAt: Date | string | null;
  lastError: string | null;
}

function toAccount(row: AccountRow): CalendarAccount {
  return {
    id: row.id,
    provider: row.provider,
    name: row.name,
    color: row.color,
    active: row.active,
    lastSyncAt: row.lastSyncAt == null ? null : new Date(row.lastSyncAt).toISOString(),
    lastError: row.lastError,
  };
}

// ─── Встречи (внутренние calendar_events, calendar_account_id IS NULL) ────────

/**
 * «Весь день» хранится датой (полночь UTC), а не моментом «00:00 в поясе
 * автора» — иначе при смене пояса событие уезжало на соседний день (GitLab #110,
 * all-day.ts). Встречу со временем не трогаем.
 */
function storedMeetingDates(input: CalendarEventInput, timeZone: string): MeetingDates {
  const endAt = input.endAt ?? null;
  if (!input.allDay) return { startAt: input.startAt, endAt };
  return { startAt: allDayContainer(input.startAt, timeZone), endAt: endAt == null ? null : allDayContainer(endAt, timeZone) };
}

/** Создать внутреннюю встречу владельца. */
export async function createMeeting(
  viewer: Viewer, input: CalendarEventInput,
  options: { db?: Db; recordId?: number | null; repeat?: MeetingRepeat } = {},
): Promise<CalendarEvent> {
  if (input.outcome) throw Object.assign(new Error('Итог можно записать после сохранения встречи'), { status: 400 });
  await validateMeetingCrm(viewer, input);
  const acc = await accountId();
  const timeZone = await userTimezone(viewer.userId);
  const first = storedMeetingDates(input, timeZone);
  const more = options.repeat ? additionalMeetings(first, !!input.allDay, timeZone, options.repeat) : [];
  const fields = await meetingFieldPolicy(viewer);
  const linkedId = input.recordId !== undefined ? input.recordId : options.recordId ?? null;
  const insert = async (db: Db, dates: MeetingDates): Promise<MeetingRow> => {
    const row = (await db.query(
      `INSERT INTO calendar_events
         (account_id, owner_user_id, calendar_account_id, title, start_at, end_at, all_day, location, record_id)
       VALUES ($1, $2, NULL, $3, $4, $5, $6, $7, $8)
       RETURNING id,title,start_at AS "startAt",end_at AS "endAt",all_day AS "allDay",location,record_id AS "recordId",owner_user_id AS "ownerUserId"`,
      [acc, viewer.userId, input.title, dates.startAt, dates.endAt, input.allDay ?? false, input.location ?? null, linkedId],
    )).rows[0] as MeetingRow;
    row.crmRecordId = await syncMeetingCrm(db, viewer, row.id, { ...input, ...dates }, linkedId);
    return row;
  };
  // Одна транзакция на все встречи и связанные записи CRM. Как и прежде,
  // клиент получает первую встречу и обновляет видимый диапазон календаря.
  const save = async (db: Db): Promise<CalendarEvent> => {
    const row = await insert(db, first);
    for (const dates of more) await insert(db, dates);
    return meetingToEvent(row, timeZone, viewer.userId, fields);
  };
  return options.db ? save(options.db) : tx(save);
}

// Доступ к встрече не даёт права даже на идентификатор связанной записи.
function visibleMeetingLink(scope: string): string {
  return `CASE WHEN EXISTS (SELECT 1 FROM records r WHERE r.id=calendar_events.record_id
    AND r.account_id=calendar_events.account_id AND r.deleted_at IS NULL AND r.delete_requested_at IS NULL ${scope})
    THEN calendar_events.record_id END`;
}

/** Повтор принятия приглашения возвращает уже созданную личную встречу. */
export async function getMeeting(viewer: Viewer, id: number, db: Db = pool): Promise<CalendarEvent | null> {
  const acc = await accountId();
  const params: unknown[] = [acc, viewer.userId, id];
  const crmScope = recordReadScopeSql(viewer, params);
  const fields = await meetingFieldPolicy(viewer);
  const row = (await db.query(
    `SELECT id, title, start_at AS "startAt", end_at AS "endAt",
            all_day AS "allDay", location, ${visibleMeetingLink(crmScope)} AS "recordId", crm_record_id AS "crmRecordId", owner_user_id AS "ownerUserId"
       FROM calendar_events
      WHERE account_id = $1 AND owner_user_id = $2 AND id = $3
        AND calendar_account_id IS NULL
        ${fields.allDay.canView ? '' : 'AND crm_record_id IS NULL'}
        AND (crm_record_id IS NULL OR EXISTS(SELECT 1 FROM records r WHERE r.id=calendar_events.crm_record_id AND r.deleted_at IS NULL ${crmScope}))`,
    params,
  )).rows[0] as MeetingRow | undefined;
  return row && (row.crmRecordId == null || fields.allDay.canView)
    ? meetingToEvent(row, await userTimezone(viewer.userId), viewer.userId, fields) : null;
}

/** Обновить встречу владельца (полная замена полей из ввода). */
export async function updateMeeting(viewer: Viewer, id: number, input: CalendarEventInput): Promise<CalendarEvent> {
  await validateMeetingCrm(viewer, input);
  const acc = await accountId();
  const timeZone = await userTimezone(viewer.userId);
  const row = await tx(async db => {
    const current = (await db.query(`SELECT location,all_day AS "allDay",meeting_result_hash FROM calendar_events
      WHERE account_id=$1 AND owner_user_id=$2 AND id=$3 AND calendar_account_id IS NULL FOR UPDATE`, [acc, viewer.userId, id])).rows[0];
    if (!current) throw Object.assign(new Error('Встреча не найдена'), { status: 404 });
    if (input.outcome && !nextOutcomeHash(id, current.meeting_result_hash, input.outcome, input)) return null;
    const effective = { ...input, location: input.location === undefined ? current.location : input.location,
      allDay: input.allDay === undefined ? current.allDay : input.allDay };
    const dates = storedMeetingDates(effective, timeZone);
    const updated = (await db.query(
      `UPDATE calendar_events SET title=$4,start_at=$5,end_at=$6,all_day=$7,location=$8,
         record_id=CASE WHEN $10 THEN $9::bigint ELSE record_id END
       WHERE account_id=$1 AND owner_user_id=$2 AND id=$3 AND calendar_account_id IS NULL
       RETURNING id,title,start_at AS "startAt",end_at AS "endAt",all_day AS "allDay",location,record_id AS "recordId",owner_user_id AS "ownerUserId"`,
      [acc,viewer.userId,id,input.title,dates.startAt,dates.endAt,effective.allDay,effective.location,input.recordId ?? null,input.recordId !== undefined],
    )).rows[0] as MeetingRow | undefined;
    if (!updated) throw Object.assign(new Error('Встреча не найдена'), { status: 404 });
    updated.crmRecordId = await syncMeetingCrm(db, viewer, id, { ...effective, ...dates }, updated.recordId,
      new Set(Object.keys(input).filter(key => input[key as keyof CalendarEventInput] !== undefined)), input);
    if (input.recordId === undefined && updated.recordId != null && !await recordVisibleTo(updated.recordId, viewer)) {
      updated.recordId = null;
    }
    return updated;
  });
  if (!row) {
    const saved = await getMeeting(viewer, id);
    if (!saved) throw Object.assign(new Error('Встреча не найдена'), { status: 404 });
    return saved;
  }
  return meetingToEvent(row, timeZone, viewer.userId, await meetingFieldPolicy(viewer));
}

/** Удалить встречу владельца. */
export async function deleteMeeting(viewer: Viewer, id: number): Promise<{ ok: true }> {
  await assertMayDeleteMeeting(id, viewer);
  const acc = await accountId();
  await tx(async db => {
    const result = await db.query(
      `DELETE FROM calendar_events WHERE account_id=$1 AND owner_user_id=$2 AND id=$3 AND calendar_account_id IS NULL RETURNING crm_record_id`,
      [acc, viewer.userId, id],
    );
    if (!result.rowCount) throw Object.assign(new Error('Встреча не найдена'), { status: 404 });
    const crmId = result.rows[0]?.crm_record_id;
    if (crmId != null) {
      const recordId = Number(crmId);
      const updated = await db.query(
        'UPDATE records SET deleted_at=now(),updated_at=now() WHERE id=$1 AND account_id=$2 AND deleted_at IS NULL',
        [recordId, acc],
      );
      if (updated.rowCount) {
        await logTrashAction(db, recordId, viewer.userId, 'deleted');
        await emit(db, {
          accountId: acc,
          aggregateType: 'record',
          aggregateId: recordId,
          type: 'record.deleted',
          payload: { recordId },
          actorId: viewer.userId,
        });
      }
    }
  });
  return { ok: true };
}

/** Встреча в сквозном поиске (⌘K): по ней человек переходит в календарь на её день. */
export interface MeetingHit {
  id: number;
  title: string;
  startAt: string;
  allDay: boolean;
  location: string | null;
}

const MEETING_SEARCH_LIMIT = 10;

/**
 * Встречи пользователя (свои и те, куда он приглашён участником) по названию и
 * месту — для «Поиска везде». Условие видимости совпадает с fetchMeetingEvents.
 * Внешние календари не храним у себя, их здесь нет.
 */
export async function searchMeetings(q: string, viewer: Viewer, limit = MEETING_SEARCH_LIMIT): Promise<MeetingHit[]> {
  const term = q.trim();
  if (!term) return [];
  const acc = await accountId();
  const params: unknown[] = [acc, viewer.userId, containsPattern(term.slice(0, 200)), Math.max(1, Math.min(limit, 50))];
  const crmScope = recordReadScopeSql(viewer, params);
  const fields = await meetingFieldPolicy(viewer);
  const location = fields.location.canView ? 'location' : 'CASE WHEN crm_record_id IS NULL THEN location ELSE NULL END';
  const accessSql = viewer.isStaff === true
    ? `(owner_user_id = $2 OR EXISTS (
          SELECT 1 FROM crm_meeting_participants p
           WHERE p.account_id = calendar_events.account_id
             AND p.meeting_id = calendar_events.id
             AND p.user_id = $2
        ))`
    : 'owner_user_id = $2';
  const rows = (await pool.query(
    `SELECT id, title, start_at AS "startAt", all_day AS "allDay", ${location} AS location
       FROM calendar_events
      WHERE account_id = $1
        AND ${accessSql}
        AND calendar_account_id IS NULL
        AND (crm_record_id IS NULL OR EXISTS(SELECT 1 FROM records r WHERE r.id=calendar_events.crm_record_id AND r.account_id=calendar_events.account_id AND r.deleted_at IS NULL AND r.delete_requested_at IS NULL ${crmScope}))
        ${fields.allDay.canView ? '' : 'AND crm_record_id IS NULL'}
        AND (title ILIKE $3 OR COALESCE(${location}, '') ILIKE $3)
      ORDER BY start_at DESC, id DESC
      LIMIT $4`,
    params,
  )).rows as Array<{ id: number; title: string; startAt: Date | string; allDay: boolean; location: string | null }>;
  // Нет встреч — и пояс не нужен: getTimePreferences отвечает 404 на учётку,
  // которой нет, а пустой поиск отказом быть не должен.
  if (!rows.length) return [];
  const timeZone = await userTimezone(viewer.userId);
  return rows.map((r) => ({
    id: Number(r.id),
    title: r.title,
    // «Весь день» — местной полночью своей даты: по ней палитра открывает день (GitLab #110).
    startAt: localizeAllDay({ startAt: new Date(r.startAt).toISOString(), endAt: null, allDay: r.allDay }, timeZone).startAt,
    allDay: r.allDay,
    location: r.location,
  }));
}

interface MeetingRow {
  id: number;
  title: string;
  startAt: Date | string;
  endAt: Date | string | null;
  allDay: boolean;
  location: string | null;
  recordId: number | null;
  crmRecordId?: number | null;
  ownerUserId?: number | null;
}

/** Встреча для показа в поясе зрителя: «весь день» — местной полночью своей даты (all-day.ts). */
function meetingToEvent(row: MeetingRow, timeZone: string, viewerId?: number, fields?: MeetingFieldPolicy): CalendarEvent {
  const shown = localizeAllDay({
    startAt: new Date(row.startAt).toISOString(),
    endAt: row.endAt == null ? null : new Date(row.endAt).toISOString(),
    allDay: row.allDay,
  }, timeZone);
  return {
    id: `meeting:${row.id}`,
    source: 'meeting',
    title: row.title,
    startAt: String(shown.startAt),
    endAt: shown.endAt == null ? null : String(shown.endAt),
    allDay: row.allDay,
    location: row.crmRecordId != null && fields?.location.canView === false ? null : row.location,
    color: MEETING_COLOR,
    recordId: row.recordId,
    crmRecordId: row.crmRecordId ?? null,
    canEdit: row.ownerUserId == null || viewerId == null || Number(row.ownerUserId) === viewerId,
    readOnlyFields: row.crmRecordId == null ? [] : [
      ...(fields?.location.canEdit === false ? ['location' as const] : []),
      ...(fields?.allDay.canEdit === false ? ['allDay' as const] : []),
    ],
    calendarAccountId: null,
  };
}

// ─── Единое окно событий ──────────────────────────────────────────────────────

/**
 * Собрать все события календаря за полузакрытое окно [from, to):
 *   • задачи (records type=task с due_at в окне) под scope;
 *   • встречи (внутренние calendar_events) владельца за окно;
 *   • события активных внешних подключений пользователя через provider.ts.
 * Результат отсортирован по startAt. Весь SQL параметризован.
 */
export async function getEvents(
  viewer: Viewer,
  from: Date,
  to: Date,
  scope: CalendarScope = 'mine',
  teamId?: number,
  taskOptions: TaskViewOptions = {},
): Promise<CalendarEvent[]> {
  // Пояс, в котором человек смотрит календарь (личный → организация → браузер):
  // в нём «весь день» задач и встреч и границы суток внешних событий.
  const timeZone = await userTimezone(viewer.userId);
  const [tasks, meetings, external] = await Promise.all([
    fetchTaskEvents(viewer, from, to, scope, teamId, taskOptions, timeZone),
    fetchMeetingEvents(viewer, from, to, timeZone),
    fetchExternalEvents(viewer, from, to, timeZone),
  ]);
  const all = [...tasks, ...meetings, ...external];
  all.sort((a, b) => a.startAt.localeCompare(b.startAt));
  return all;
}

/** First-party calendar reads use local data only; the durable worker refreshes external snapshots. */
export async function getEventsSnapshot(
  viewer: Viewer, from: Date, to: Date, scope: CalendarScope = 'mine',
  teamId?: number, taskOptions: TaskViewOptions = {},
) {
  normalizeSnapshotWindow(from, to);
  const timeZone = await userTimezone(viewer.userId);
  const [tasks, meetings, external] = await Promise.all([
    fetchTaskEvents(viewer, from, to, scope, teamId, taskOptions, timeZone),
    fetchMeetingEvents(viewer, from, to, timeZone),
    readExternalSnapshot(viewer.userId, from, to),
  ]);
  const events = [...tasks, ...meetings, ...external.accounts.flatMap((account) =>
    projectExternalEvents(account.events ?? [], { id: account.accountId, color: account.color }, from, to, timeZone, {
      scopedIds: true,
      onInvalidDate: (eventId) => lg.warn({ calendarAccountId: account.accountId, eventId }, 'дата события не существует в личном часовом поясе'),
    }))];
  events.sort((a, b) => a.startAt.localeCompare(b.startAt));
  return {
    events,
    externalSync: {
      accounts: external.accounts.map(({ events: _events, ...state }) => state),
      pollAfterMs: external.pollAfterMs,
    },
  };
}

/**
 * Ближайшие встречи человека для «Моей работы» (GitLab #388): свои и из снимка
 * внешних календарей, без задач — они на том экране и так перед глазами.
 */
export async function upcomingMeetings(viewer: Viewer, now = new Date(), days = 7, limit = 4): Promise<CalendarEvent[]> {
  // Окно от начала суток UTC: от «сейчас» каждый вход заводил бы снимку внешнего календаря новый период.
  const from = new Date(Math.floor(now.getTime() / DAY_MS) * DAY_MS);
  const to = new Date(from.getTime() + days * DAY_MS);
  const timeZone = await userTimezone(viewer.userId);
  const [meetings, external] = await Promise.all([
    fetchMeetingEvents(viewer, from, to, timeZone), readExternalSnapshot(viewer.userId, from, to)]);
  const outside = external.accounts.flatMap((account) =>
    projectExternalEvents(account.events ?? [], { id: account.accountId, color: account.color }, from, to, timeZone, {
      scopedIds: true,
      onInvalidDate: (eventId) => lg.warn({ calendarAccountId: account.accountId, eventId }, 'дата события не существует в личном часовом поясе'),
    }));
  return [...meetings, ...outside]
    .filter((event) => new Date(event.endAt ?? event.startAt).getTime() > now.getTime())
    .sort((a, b) => a.startAt.localeCompare(b.startAt))
    .slice(0, limit);
}

/** Задачи с due_at в окне под выбранным scope (RBAC как в records.ts). */
async function fetchTaskEvents(
  viewer: Viewer, from: Date, to: Date, scope: CalendarScope, teamId: number | undefined,
  taskOptions: TaskViewOptions, timeZone: string,
): Promise<CalendarEvent[]> {
  const acc = await accountId();
  const ot = await getObjectTypeByKey(TASK_OBJECT_TYPE_KEY);
  if (!ot) return [];

  const params: unknown[] = [acc, ot.id, from.toISOString(), to.toISOString()];
  // Базовые права действуют при любом режиме календаря, в том числе team.
  let scopeSql = recordReadScopeSql(viewer, params, await readScopeOf(viewer));

  // Старый scope=all остаётся явным административным переключением;
  // team дополнительно сужает персональную выборку, но не расширяет её.
  const selectedScope = await resolveTaskViewScope(viewer, {
    ...taskOptions,
    taskScope: taskOptions.taskScope ?? (scope === 'all' ? 'all' : 'mine'),
  });
  scopeSql += ` ${taskViewScopeSql(selectedScope, params, true)}`;
  if (teamId != null) {
    // team-фильтр применим и к mine/all как дополнительное сужение.
    params.push(teamId);
    scopeSql += ` AND r.team_id = $${params.length}`;
  }

  const rows = (await pool.query(
    `SELECT r.id, r.title, r.due_at AS "dueAt", s.color AS "statusColor"
       FROM records r
       LEFT JOIN statuses s ON s.id = r.status_id
      WHERE r.account_id = $1
        AND r.object_type_id = $2
        AND r.deleted_at IS NULL
        AND r.due_at IS NOT NULL
        AND r.due_at >= $3 AND r.due_at < $4
        ${scopeSql}
      ORDER BY r.due_at, r.id`,
    params
  )).rows as Array<{
    id: number;
    title: string;
    dueAt: Date | string;
    statusColor: string | null;
  }>;

  return rows.map((r): CalendarEvent => ({
    id: `task:${r.id}`,
    source: 'task',
    title: r.title,
    // Момент срока остаётся как есть: перенос мышью сохраняет 23:59, то есть
    // «датой без времени», а не превращает срок в полночь.
    startAt: new Date(r.dueAt).toISOString(),
    endAt: null,
    // Срок датой без времени хранится 23:59 пояса — в календаре это «весь
    // день», а не встреча в 23:59 (GitLab #117).
    allDay: isDateOnlyDue(r.dueAt, timeZone),
    location: null,
    color: r.statusColor ?? TASK_FALLBACK_COLOR,
    recordId: r.id,
    calendarAccountId: null,
  }));
}

/**
 * Внутренние встречи владельца за окно при любом выбранном срезе задач.
 */
async function fetchMeetingEvents(viewer: Viewer, from: Date, to: Date, timeZone: string): Promise<CalendarEvent[]> {
  const acc = await accountId();
  // «Весь день» хранится полночью UTC своей даты, а окно — местные сутки: запас
  // по суткам с обеих сторон, точный отбор — после перевода в пояс зрителя.
  const params: unknown[] = [acc, new Date(from.getTime() - DAY_MS).toISOString(), new Date(to.getTime() + DAY_MS).toISOString()];
  let ownerSql = '';
  // Встречи показываем владельцу всегда; команда/все — встречи владельца тоже
  // (личный календарь). Здесь оставляем скоуп по владельцу для согласованности.
  params.push(viewer.userId);
  const participantParam = params.length;
  const crmScope = recordReadScopeSql(viewer, params);
  const fields = await meetingFieldPolicy(viewer);
  ownerSql = ` AND (owner_user_id = $${participantParam} OR EXISTS (SELECT 1 FROM crm_meeting_participants p WHERE p.account_id=calendar_events.account_id AND p.meeting_id=calendar_events.id AND p.user_id=$${participantParam}))
    ${fields.allDay.canView ? '' : 'AND crm_record_id IS NULL'}
    AND (crm_record_id IS NULL OR EXISTS(SELECT 1 FROM records r WHERE r.id=calendar_events.crm_record_id AND r.deleted_at IS NULL ${crmScope}))`;

  const rows = (await pool.query(
    `SELECT id, title, start_at AS "startAt", end_at AS "endAt",
            all_day AS "allDay", location, ${visibleMeetingLink(crmScope)} AS "recordId", crm_record_id AS "crmRecordId", owner_user_id AS "ownerUserId"
       FROM calendar_events
      WHERE account_id = $1
        AND calendar_account_id IS NULL
        -- Пересечение с окном, а не только начало в нём: встреча 23:30–00:30
        -- нужна и окну следующих суток (GitLab #109).
        AND start_at < $3 AND (start_at >= $2 OR end_at > $2)
        ${ownerSql}
      ORDER BY start_at, id`,
    params
  )).rows as MeetingRow[];

  return rows.filter(row => row.crmRecordId == null || fields.allDay.canView)
    .map((row) => meetingToEvent(row, timeZone, viewer.userId, fields)).filter((event) => overlapsWindow(event, from, to));
}

/** События активных внешних подключений пользователя за окно (через provider.ts). */
async function fetchExternalEvents(viewer: Viewer, from: Date, to: Date, timeZone: string): Promise<CalendarEvent[]> {
  const acc = await accountId();
  const accounts = (await pool.query(
    `SELECT id, provider, color, config, sync_revision
       FROM calendar_accounts
      WHERE account_id = $1 AND user_id = $2 AND active = true
      ORDER BY id`,
    [acc, viewer.userId]
  )).rows as Array<{
    id: number;
    provider: CalendarProviderKind;
    color: string;
    config: Record<string, unknown> | null;
    sync_revision: number;
  }>;

  if (accounts.length === 0) return [];
  // Провайдеры фильтруют UTC-контейнер даты ещё до перевода в местную полночь.
  // В Лос-Анджелесе 6 октября начинается позже UTC00, в Якутске — раньше:
  // запас по суткам не даёт потерять DATE у границы окна любого пояса.
  const dayMs = 86_400_000;
  const providerFrom = new Date(from.getTime() - dayMs);
  const providerTo = new Date(to.getTime() + dayMs);
  const perAccount = await Promise.all(
    accounts.map(async (a): Promise<CalendarEvent[]> => {
      const ref: CalendarAccountRef = {
        id: a.id,
        provider: a.provider,
        color: a.color,
        config: a.config ?? {},
        accountId: acc,
        userId: viewer.userId,
        syncRevision: Number(a.sync_revision),
      };
      // Отказ одного подключения не имеет права уносить весь календарь: задачи
      // и встречи лежат в нашей базе и обязаны показаться даже когда внешний
      // сервер недоступен или токен протух. Причину пишем рядом с подключением —
      // экран «Календари» покажет, что именно сломалось.
      let events;
      try {
        events = await externalEventCache.get(acc, viewer.userId, ref, providerFrom, providerTo,
          () => getCalendarProvider(ref).fetchEvents(providerFrom, providerTo));
      } catch (e) {
        const raw = e instanceof Error ? e.message : String(e);
        lg.warn({ calendarAccountId: a.id, provider: a.provider, err: raw },
          'внешний календарь не синхронизировался');
        await noteSyncResult(a.id, syncErrorText(raw), acc, viewer.userId, Number(a.sync_revision));
        return [];
      }
      await noteSyncResult(a.id, null, acc, viewer.userId, Number(a.sync_revision));
      return projectExternalEvents(events, a, from, to, timeZone, {
        onInvalidDate: (eventId) => lg.warn({ calendarAccountId: a.id, eventId }, 'дата события не существует в личном часовом поясе'),
      });
    })
  );

  return perAccount.flat();
}

/** Длина причины отказа, которую имеет смысл показывать в списке подключений. */
const SYNC_ERROR_MAX = 300;

/**
 * Причина отказа человеческим языком. `fetch failed` — это всё, что undici
 * отдаёт при недостижимом хосте, отказе TLS и опечатке в адресе: показывать
 * это пользователю бессмысленно.
 */
function syncErrorText(raw: string): string {
  const text = raw.trim();
  if (text === 'fetch failed' || text === '') return 'сервер календаря недоступен';
  if (/aborted|timeout/i.test(text)) return 'сервер календаря не ответил вовремя';
  if (/\b401\b|unauthor/i.test(text)) return 'доступ отклонён — проверьте логин, пароль или переподключите календарь';
  if (/\b403\b|forbidden/i.test(text)) return 'сервер календаря отказал в доступе';
  if (/\b404\b/.test(text)) return 'календарь не найден по указанному адресу';
  return text.length > SYNC_ERROR_MAX ? `${text.slice(0, SYNC_ERROR_MAX)}…` : text;
}

/** Как долго держим прежнюю отметку об успехе, не переписывая её на каждый показ. */
const SYNC_NOTE_TTL = '5 minutes';

/**
 * Записать исход опроса подключения. Пишем не на каждый показ календаря: пока
 * состояние то же и отметка свежая — UPDATE не выполняется (экран календаря
 * перечитывается при каждом переключении месяца).
 * Ошибка записи состояния не должна ломать выдачу событий — глотаем её в лог.
 */
async function noteSyncResult(
  calendarAccountId: number, error: string | null, tenantId: number, userId: number, revision: number,
): Promise<void> {
  try {
    await pool.query(
      `UPDATE calendar_accounts
          SET last_sync_at = CASE WHEN $2::text IS NULL THEN now() ELSE last_sync_at END,
              last_error = $2
        WHERE id = $1
          AND account_id = $3 AND user_id = $4 AND sync_revision = $5 AND active
          AND (last_error IS DISTINCT FROM $2
               OR last_sync_at IS NULL
               OR last_sync_at < now() - INTERVAL '${SYNC_NOTE_TTL}')`,
      [calendarAccountId, error, tenantId, userId, revision]
    );
  } catch (e) {
    lg.warn({ calendarAccountId, err: e instanceof Error ? e.message : String(e) },
      'не удалось записать состояние синхронизации календаря');
  }
}
