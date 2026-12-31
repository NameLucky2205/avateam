// Звонок клиенту из карточки (GitLab #290).
//
// Было: чтобы перезвонить клиенту из очереди, сотрудник набирает номер руками —
// исходящий не привязан к обращению, пока АТС не пришлёт событие.
//
// Стало: кнопка «Позвонить». АТС Ростелекома звонит на добавочный сотрудника и
// после ответа соединяет с клиентом. Кто и из какой записи начал звонок,
// запоминается сразу: когда придут события АТС, звонок ляжет в ту же запись с
// именем сотрудника.
//
// Добавочный «подтверждён», когда в справочнике АТС ровно один абонент с почтой
// сотрудника, это не номер группы и такая почта у одного сотрудника. Вручную
// добавочный не вводится: иначе можно было бы заставить звонить чужой телефон.

import { phoneKey, t } from '@avateam/shared';
import { pool, type Db } from '../db.js';
import { accountId } from '../metamodel.js';
import { primaryAccountId } from '../primary-account.js';
import { readScopeOf } from '../dev/project-access.js';
import { recordReadScopeSql, type Viewer } from '../records.js';
import { isRecordAuditor } from '../records/assignees.js';
import { can } from '../permissions.js';
import { assertMayHandleTicket } from '../helpdesk/rights.js';
import { log } from '../logger.js';
import { createRostelecomApiClient, type ProviderDirectory, type RostelecomApiConfig } from './rostelecom-client.js';
import { rostelecomConfig } from './rostelecom.js';

const lg = log('call-back');
const DIRECTORY_TTL_MS = 5 * 60_000;
/** Запас на расхождение часов АТС и сервера при поиске начатого звонка без сессии. */
const ORIGIN_WINDOW_BEFORE = '5 minutes';
const ORIGIN_WINDOW_AFTER = '1 minute';

export interface CallBackDependencies {
  config(): RostelecomApiConfig | null;
  accountId(): Promise<number>;
  primaryAccountId(): Promise<number>;
  db: Db;
  createClient(config: RostelecomApiConfig): Pick<ReturnType<typeof createRostelecomApiClient>, 'usersInfo' | 'callBack'>;
  now(): Date;
  isRecordAuditor?(recordId: number, userId: number): Promise<boolean>;
  canEditRecordType?(typeKey: string, role: Viewer['role']): Promise<boolean>;
  assertMayHandleTicket?: typeof assertMayHandleTicket;
}
export interface CallBackAvailability { available: boolean; extension: string | null; reason: string | null }
export interface CallBackInput { recordId: number; phone: string }

/** Сколько звонков один сотрудник может начать из карточек: каждый заставляет звонить настоящий телефон. */
const PER_MINUTE = 5;
const PER_DAY = 200;
/** Только российские номера: кнопка не должна стать способом набрать через АТС платный зарубежный номер. */
const RUSSIAN_NUMBER = /^7\d{10}$/;
const mayCall = (viewer: Viewer): boolean => viewer.isStaff;

const refuse = (status: number, message: string): Error => Object.assign(new Error(message), { status });
const NO_EXTENSION = 'В АТС нет добавочного номера с вашей почтой. Попросите администратора АТС указать вашу почту у абонента.';
const NOT_CONFIGURED = 'Звонки через АТС не настроены';
const PBX_DOWN = 'АТС недоступна. Повторите попытку позже.';

export function createCallBack(deps: CallBackDependencies) {
  let directory: { expiresAt: number; domain: string; value: ProviderDirectory } | null = null;

  async function isAuditorOf(recordId: number, userId: number): Promise<boolean> {
    if (deps.isRecordAuditor) return deps.isRecordAuditor(recordId, userId);
    const res = await deps.db.query(
      `SELECT 1 FROM record_assignees WHERE record_id=$1 AND user_id=$2 AND role='auditor'`,
      [recordId, userId],
    );
    return res.rows.length > 0;
  }

  async function context(): Promise<{ acc: number; config: RostelecomApiConfig } | null> {
    const config = deps.config(); if (!config) return null;
    const acc = await deps.accountId();
    return acc === await deps.primaryAccountId() ? { acc, config } : null;
  }
  async function loadDirectory(config: RostelecomApiConfig): Promise<ProviderDirectory> {
    const now = deps.now().getTime();
    if (directory && directory.domain === config.domain && directory.expiresAt > now) return directory.value;
    const value = await deps.createClient(config).usersInfo();
    directory = { expiresAt: now + DIRECTORY_TTL_MS, domain: config.domain, value };
    return value;
  }
  /** null — добавочный не подтверждён; исключение — справочник АТС недоступен. */
  async function extensionOf(acc: number, config: RostelecomApiConfig, viewer: Viewer): Promise<string | null> {
    const me = (await deps.db.query<{ email: string; same: number }>(
      `SELECT lower(btrim(u.email)) AS email,
              (SELECT count(*)::int FROM users o WHERE o.account_id=u.account_id AND o.kind='staff' AND lower(btrim(o.email))=lower(btrim(u.email))) AS same
       FROM users u WHERE u.account_id=$1 AND u.id=$2 AND u.kind='staff' AND NULLIF(btrim(u.email),'') IS NOT NULL`,
      [acc, viewer.userId])).rows[0];
    if (!me || Number(me.same) !== 1) return null;
    const book = await loadDirectory(config);
    const groups = new Set(book.groups.map((g) => g.extension));
    const mine = book.users.filter((u) => u.email?.trim().toLowerCase() === me.email.trim().toLowerCase());
    const extension = mine.length === 1 ? mine[0]!.extension : null;
    return extension && /^\d{1,10}$/.test(extension) && !groups.has(extension) ? extension : null;
  }

  const checkCanEditType = deps.canEditRecordType ?? ((typeKey: string, role: Viewer['role']) => can(typeKey, role, 'edit'));
  const checkMayHandleTicket = deps.assertMayHandleTicket ?? assertMayHandleTicket;

  async function findReadableRecord(recordId: number, acc: number, viewer: Viewer): Promise<{ objectTypeKey: string | null } | null> {
    const params: unknown[] = [recordId, acc];
    const scope = recordReadScopeSql(viewer, params, await readScopeOf(viewer));
    const row = (await deps.db.query<{ objectTypeKey?: string | null }>(
      `SELECT ot.key AS "objectTypeKey"
         FROM records r
         LEFT JOIN object_types ot ON ot.id = r.object_type_id
        WHERE r.id=$1 AND r.account_id=$2 AND r.deleted_at IS NULL ${scope}`,
      params,
    )).rows[0];
    return row ? { objectTypeKey: row.objectTypeKey ?? null } : null;
  }

  /** Показывать ли кнопку «Позвонить». Ошибка АТС — это «сейчас нельзя», а не «нет добавочного». */
  async function availability(viewer: Viewer, recordId?: number): Promise<CallBackAvailability> {
    if (!mayCall(viewer)) return { available: false, extension: null, reason: 'Звонки доступны только сотрудникам с правом работы с обращениями' };
    const ctx = await context();
    if (!ctx) return { available: false, extension: null, reason: NOT_CONFIGURED };
    if (recordId != null) {
      const readable = await findReadableRecord(recordId, ctx.acc, viewer);
      if (!readable) return { available: false, extension: null, reason: null };
      if (await isAuditorOf(recordId, viewer.userId)) {
        return { available: false, extension: null, reason: t('Роль «наблюдатель» на этой записи — доступно только чтение') };
      }
      if (readable.objectTypeKey && !(await checkCanEditType(readable.objectTypeKey, viewer.role))) {
        return { available: false, extension: null, reason: t('Недостаточно прав: редактирование записей этого типа запрещено') };
      }
    }
    try {
      const extension = await extensionOf(ctx.acc, ctx.config, viewer);
      return extension ? { available: true, extension, reason: null } : { available: false, extension: null, reason: NO_EXTENSION };
    } catch {
      lg.warn('справочник АТС недоступен');
      return { available: false, extension: null, reason: PBX_DOWN };
    }
  }

  async function start(viewer: Viewer, input: CallBackInput): Promise<{ sessionId: string | null; extension: string }> {
    if (!mayCall(viewer)) throw refuse(403, 'Звонки доступны только сотрудникам с правом работы с обращениями');
    const ctx = await context();
    if (!ctx) throw refuse(409, NOT_CONFIGURED);
    const { acc, config } = ctx;
    const phone = phoneKey(input.phone);
    if (!phone || !RUSSIAN_NUMBER.test(phone)) throw refuse(400, 'Номер не распознан: из карточки можно звонить на российские номера');

    const readable = await findReadableRecord(input.recordId, acc, viewer);
    if (!readable) throw refuse(404, 'Запись не найдена');
    if (await isAuditorOf(input.recordId, viewer.userId)) {
      throw refuse(403, t('Роль «наблюдатель» на этой записи — доступно только чтение'));
    }
    if (readable.objectTypeKey && !(await checkCanEditType(readable.objectTypeKey, viewer.role))) {
      throw refuse(403, t('Недостаточно прав: редактирование записей этого типа запрещено'));
    }
    await checkMayHandleTicket(input.recordId, { userId: viewer.userId, role: viewer.role });
    // Номер должен принадлежать записи, её контакту, организации или уже звучать в её звонках:
    // иначе кнопка стала бы способом набрать через АТС любой номер.
    const belongs = (await deps.db.query(
      `SELECT 1 FROM records r WHERE r.id=$1 AND r.account_id=$2 AND r.deleted_at IS NULL AND (
         $3 = ANY(phone_keys(r.data->>'phone') || phone_keys(r.data->>'phones'))
         OR EXISTS (SELECT 1 FROM records p WHERE p.account_id=r.account_id AND p.deleted_at IS NULL
                    AND (p.id=r.contact_id OR p.id=r.counterparty_id OR p.counterparty_id=r.id)
                    AND $3 = ANY(phone_keys(p.data->>'phone') || phone_keys(p.data->>'phones')))
         OR EXISTS (SELECT 1 FROM record_actions a WHERE a.record_id=r.id AND a.channel='phone' AND NOT a.is_deleted
                    AND phone_key(a.payload->'from'->>'phone') = $3))`,
      [input.recordId, acc, phone])).rows.length > 0;
    if (!belongs) throw refuse(400, 'Этот номер не указан в записи и у её контакта');

    let extension: string | null;
    try { extension = await extensionOf(acc, config, viewer); }
    catch { lg.warn('справочник АТС недоступен'); throw refuse(502, PBX_DOWN); }
    if (!extension) throw refuse(409, NO_EXTENSION);

    const recent = (await deps.db.query<{ minute: number; day: number }>(
      `SELECT count(*) FILTER (WHERE created_at > $3::timestamptz - interval '1 minute')::int AS minute, count(*)::int AS day
       FROM phone_call_origins WHERE account_id=$1 AND user_id=$2 AND created_at > $3::timestamptz - interval '1 day'`,
      [acc, viewer.userId, deps.now().toISOString()])).rows[0];
    if (Number(recent?.minute ?? 0) >= PER_MINUTE || Number(recent?.day ?? 0) >= PER_DAY) throw refuse(429, 'Слишком много звонков подряд. Повторите через минуту.');

    let sessionId: string | null;
    // Текст ошибки провайдера наружу не отдаём: в нём бывают реквизиты запроса.
    try { sessionId = (await deps.createClient(config).callBack({ phone, extension })).sessionId; }
    catch { lg.warn({ recordId: input.recordId, userId: viewer.userId }, 'АТС не приняла обратный звонок'); throw refuse(502, PBX_DOWN); }

    await deps.db.query(
      `INSERT INTO phone_call_origins(account_id,domain,session_id,user_id,record_id,extension,phone_key)
       VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
      [acc, config.domain, sessionId, viewer.userId, input.recordId, extension, phone]);
    // Кто, откуда и куда звонил — в журнал; номер только последними цифрами.
    lg.info({ userId: viewer.userId, recordId: input.recordId, extension, phoneTail: phone.slice(-4) }, 'обратный звонок начат');
    return { sessionId, extension };
  }
  return { availability, start };
}

const service = createCallBack({ config: () => rostelecomConfig(), accountId, primaryAccountId, db: pool,
  createClient: createRostelecomApiClient, now: () => new Date(), isRecordAuditor });
export const callBackAvailability = service.availability;
export const startCallBack = service.start;

export interface CallOrigin { recordId: number; userId: number; userName: string }
export interface CallOriginQuery { domain: string; sessionId: string; extension: string | null; phone: string; startedAt: string }

/**
 * Кто начал этот исходящий из карточки. Сначала по сессии из ответа call_back;
 * если АТС нумерует события иначе — по добавочному и номеру клиента рядом по времени.
 */
export async function callOriginFor(client: Db, acc: number, q: CallOriginQuery): Promise<CallOrigin | null> {
  // Найденная строка закрепляется за этой сессией: следующий звонок тем же номером её уже не получит.
  const row = (await client.query<{ recordId: number; userId: number; userName: string | null }>(
    `WITH found AS (
       SELECT o.id FROM phone_call_origins o
       WHERE o.account_id=$1 AND o.domain=$2 AND (o.session_id=$3 OR (o.claimed_at IS NULL AND $4::text IS NOT NULL
         AND o.extension=$4 AND o.phone_key=$5
         AND o.created_at BETWEEN $6::timestamptz - interval '${ORIGIN_WINDOW_BEFORE}' AND $6::timestamptz + interval '${ORIGIN_WINDOW_AFTER}'))
       ORDER BY COALESCE(o.session_id=$3,false) DESC, o.created_at DESC LIMIT 1 FOR UPDATE
     ), claimed AS (
       UPDATE phone_call_origins o SET claimed_at=COALESCE(o.claimed_at,now()), session_id=$3 FROM found WHERE o.id=found.id
       RETURNING o.record_id, o.user_id, o.account_id
     )
     SELECT c.record_id AS "recordId", c.user_id AS "userId",
            COALESCE(NULLIF(btrim(COALESCE(u.name,'') || ' ' || COALESCE(u.surname,'')), ''), u.login) AS "userName"
     FROM claimed c JOIN users u ON u.id=c.user_id AND u.account_id=c.account_id`,
    [acc, q.domain, q.sessionId, q.extension, q.phone, q.startedAt])).rows[0];
  return row ? { recordId: Number(row.recordId), userId: Number(row.userId), userName: row.userName ?? `Сотрудник #${row.userId}` } : null;
}
