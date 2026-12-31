/**
 * Очередь обращений: поступление, «Взять в работу», ответ клиента.
 *
 * Решение владельца (12.10.2026): обращение рождается без исполнителя и падает в
 * общую очередь линии; уведомление получают все операторы линии; кто первым
 * нажал «Взять в работу», тот и исполнитель, а время от поступления до взятия —
 * время реакции. Тумблер «Распределять автоматически» отдаёт новое обращение
 * оператору с наименьшей нагрузкой (distribution.ts).
 */
import type pg from 'pg';
import { formatReaction, isValidTimezone, reactionSeconds, t } from '@avateam/shared';
import { tx } from '../db.js';
import { log } from '../logger.js';
import { accountId } from '../metamodel.js';
import { notify, notifyMany } from '../notifications.js';
import { setStatusInTransaction } from '../records.js';
import type { Role } from '../auth/sessions.js';
import { pickOperator } from './distribution.js';
import { assigneeIdsOf, lineOperators, operatorLoads } from './operators.js';
import { getDistribution } from './settings.js';
import { getRoutingSettings } from './routing.js';
import { operatorsOnShift, routingCandidates } from './routing-rules.js';

const lg = log('helpdesk');

export interface TicketRef { recordId: number; title: string; typeId: number }

/** Типы уведомлений очереди: по ним гасятся «устаревшие» и не дублируются новые. */
export const QUEUE_NOTIFICATION_TYPES = ['ticket_new', 'client_message', 'assigned'] as const;

const PREVIEW_MAX = 120;

const fail = (status: number, message: string): Error => Object.assign(new Error(message), { status });

async function userName(c: pg.PoolClient, userId: number): Promise<string> {
  const row = (await c.query(
    `SELECT NULLIF(btrim(COALESCE(name,'') || ' ' || COALESCE(surname,'')), '') AS name FROM users WHERE id = $1`,
    [userId]
  )).rows[0] as { name: string | null } | undefined;
  return row?.name ?? `Пользователь ${userId}`;
}

const DEFAULT_ZONE = 'Europe/Moscow';

async function accountZone(c: pg.PoolClient, acc: number): Promise<string> {
  const raw = ((await c.query('SELECT timezone FROM accounts WHERE id = $1', [acc])).rows[0]?.timezone ?? '').trim();
  return raw && isValidTimezone(raw) ? raw : DEFAULT_ZONE;
}

async function logSystem(
  c: pg.PoolClient, recordId: number, authorId: number | null, text: string, payload: Record<string, unknown>
): Promise<void> {
  await c.query(
    `INSERT INTO record_actions (record_id, author_id, type, text, payload) VALUES ($1, $2, 'system', $3, $4::jsonb)`,
    [recordId, authorId, text, JSON.stringify(payload)]
  );
}

async function loadRoutingContext(c: pg.PoolClient, acc: number, recordId: number) {
  return (await c.query(
    `SELECT r.title,r.data->>'channelKey' AS channel,r.contact_id AS "contactId",r.counterparty_id AS "counterpartyId",
        COALESCE(first_in.text,'') AS text, first_in.payload->>'via' AS via, first_in.payload->>'botId' AS "botId"
        FROM records r LEFT JOIN LATERAL (
          SELECT a.text, a.payload FROM record_actions a
          WHERE a.record_id=r.id AND a.type IN ('message','email') AND a.direction='in' AND a.channel=r.data->>'channelKey'
          ORDER BY a.id LIMIT 1
        ) first_in ON true
        WHERE r.id=$1 AND r.account_id=$2`,
    [recordId, acc],
  )).rows[0];
}

async function applyRoutingResponsible(
  c: pg.PoolClient,
  acc: number,
  recordId: number,
  route: { ruleId: string | null; responsibleId: number | null },
): Promise<void> {
  if (route.responsibleId == null) return;
  const responsible = await c.query(
    `UPDATE records SET helpdesk_responsible_id=$1 WHERE id=$2 AND account_id=$3
      AND EXISTS(SELECT 1 FROM users u WHERE u.id=$1 AND u.account_id=$3 AND u.status='active' AND u.kind='staff' AND u.is_staff AND u.type='user')`,
    [route.responsibleId, recordId, acc],
  );
  if (responsible.rowCount) {
    await c.query(
      `INSERT INTO record_assignees(record_id,user_id,role) VALUES($1,$2,'participant') ON CONFLICT DO NOTHING`,
      [recordId, route.responsibleId],
    );
    await logSystem(c, recordId, null, `назначен ответственный за обращение: ${await userName(c, route.responsibleId)}`,
      { kind: 'helpdesk_responsible', userId: route.responsibleId, routingRule: route.ruleId });
  }
}

/**
 * Автораспределение. Блокировка на аккаунт: два обращения в одну секунду иначе
 * прочли бы одну и ту же нагрузку и достались бы одному человеку.
 */
async function autoAssign(c: pg.PoolClient, acc: number, ticket: TicketRef, operators: number[]): Promise<number | null> {
  if (!operators.length) return null;
  // Пояс — тем же соединением и ДО блокировки: за вторым соединением пула под
  // блокировкой наплыв обращений вставал бы намертво (все ждут друг друга).
  const timeZone = await accountZone(c, acc);
  await c.query(`SELECT pg_advisory_xact_lock(hashtextextended('helpdesk.distribution:' || $1::text, 0))`, [acc]);
  const settings = await getRoutingSettings(c, acc);
  const context = await loadRoutingContext(c, acc, ticket.recordId);
  const route = context ? routingCandidates(settings, context, operators) : { ids: operators, ruleId: null, responsibleId: null };
  await applyRoutingResponsible(c, acc, ticket.recordId, route);
  const available = operatorsOnShift(settings, route.ids, new Date(), timeZone);
  if (!available.length) return null;
  const userId = pickOperator(await operatorLoads(c, acc, available, ticket.typeId, timeZone));
  if (userId == null) return null;
  await c.query(
    `INSERT INTO record_assignees (record_id, user_id, role) VALUES ($1, $2, 'assignee') ON CONFLICT DO NOTHING`,
    [ticket.recordId, userId]
  );
  await logSystem(c, ticket.recordId, null, `назначен исполнитель: ${await userName(c, userId)} (автораспределение)`,
    { kind: 'assignee', action: 'added', userId, role: 'assignee', auto: true, routingRule: route.ruleId });
  await notify(acc, userId, 'assigned', t('Вам назначено обращение №{id}: «{title}»', { id: ticket.recordId, title: ticket.title }), ticket.recordId, c);
  return userId;
}

/**
 * Операторы линии — участники обращения, если иначе его не видят.
 *
 * Оператор из настроек бота мог не состоять в команде обращения: уведомление
 * «Новое обращение» он получал, а открыть и взять обращение — нет (404),
 * потому что член команды видит только записи, где он автор, исполнитель или
 * участник. Участник видит запись, но уведомлений о комментариях и статусах не
 * получает — их шлют исполнителям.
 *
 * Было (жучок №131): у линии без своих операторов (ящик поддержки, бот без
 * настроек) операторы — вся команда обращения, и в «Участники» записывались все
 * 14 сотрудников: карточка выглядела так, будто обращение ведут все сразу.
 * Члену команды участие не нужно — он видит обращение через команду. Исключение
 * — видимость «только свои» (row_scope='own'): там видно лишь то, где ты
 * автор или участник, и участие остаётся.
 */
async function addLineParticipants(c: pg.PoolClient, recordId: number, operators: number[]): Promise<void> {
  if (!operators.length) return;
  await c.query(
    `INSERT INTO record_assignees (record_id, user_id, role)
     SELECT $1, op, 'participant' FROM unnest($2::bigint[]) AS op
      WHERE NOT EXISTS (
        SELECT 1 FROM records r
          JOIN team_members tm ON tm.team_id = r.team_id AND tm.user_id = op
          LEFT JOIN object_permissions p ON p.object_type_id = r.object_type_id AND p.role = 'member'
         WHERE r.id = $1 AND COALESCE(p.row_scope, 'all') <> 'own')
     ON CONFLICT DO NOTHING`,
    [recordId, operators]
  );
}

/**
 * Новое обращение: правила маршрутизации работают и в 'auto', и в 'queue'.
 * В 'auto' — автоназначение по нагрузке; в 'queue' — фиксируется ответственный
 * из правила (если задан), а уведомления 'ticket_new' сужаются до кандидатов
 * правила (с откатом ко всем операторам линии, если кандидатов нет).
 */
export async function routeNewTicket(c: pg.PoolClient, acc: number, ticket: TicketRef): Promise<number | null> {
  const operators = await lineOperators(c, acc, ticket.recordId);
  await addLineParticipants(c, ticket.recordId, operators);
  const { mode } = await getDistribution(c, acc);
  if (mode === 'auto') {
    const assignee = await autoAssign(c, acc, ticket, operators);
    if (assignee != null) return assignee;
    await notifyMany(acc, operators, 'ticket_new', t('Новое обращение №{id}: «{title}»', { id: ticket.recordId, title: ticket.title }),
      ticket.recordId, c);
    return null;
  }
  const settings = await getRoutingSettings(c, acc);
  const context = await loadRoutingContext(c, acc, ticket.recordId);
  const route = context ? routingCandidates(settings, context, operators) : { ids: operators, ruleId: null, responsibleId: null };
  await applyRoutingResponsible(c, acc, ticket.recordId, route);
  const recipients = route.ids.length ? route.ids : operators;
  await notifyMany(acc, recipients, 'ticket_new', t('Новое обращение №{id}: «{title}»', { id: ticket.recordId, title: ticket.title }),
    ticket.recordId, c);
  return null;
}

/** Из каких статусов ответ клиента возвращает обращение в работу. */
const REOPEN_FROM = new Set(['waiting', 'resolved']);

/**
 * Ответ клиента возвращает обращение в работу: «Ждёт клиента» и «Решено»
 * (в окне повторного открытия, см. inbound.ts) → «В работе». Тихо — о самом
 * сообщении операторы узнают отдельным уведомлением. Смена статуса не должна
 * терять сообщение клиента, поэтому она идёт под точкой сохранения.
 */
async function reopenOnClientReply(c: pg.PoolClient, recordId: number): Promise<void> {
  const row = (await c.query(
    `SELECT s.key, EXISTS (SELECT 1 FROM statuses t WHERE t.status_set_id = s.status_set_id AND t.key = 'in_progress') AS "canReopen"
       FROM records r JOIN statuses s ON s.id = r.status_id WHERE r.id = $1`,
    [recordId]
  )).rows[0] as { key: string; canReopen: boolean } | undefined;
  if (!row || !REOPEN_FROM.has(row.key) || !row.canReopen) return;
  await c.query('SAVEPOINT helpdesk_reopen');
  try {
    await setStatusInTransaction(c, recordId, 'in_progress', null, { silent: true });
    await c.query('RELEASE SAVEPOINT helpdesk_reopen');
  } catch (err) {
    await c.query('ROLLBACK TO SAVEPOINT helpdesk_reopen');
    lg.warn({ err, recordId }, 'ticket not reopened on client reply');
  }
}

/** Кому из списка уже висит непрочитанное уведомление очереди по этой записи — второе не шлём. */
async function withoutUnread(c: pg.PoolClient, acc: number, recordId: number, userIds: number[]): Promise<number[]> {
  if (!userIds.length) return userIds;
  const pending = new Set((await c.query(
    `SELECT DISTINCT user_id FROM notifications
      WHERE account_id = $1 AND record_id = $2 AND read_at IS NULL
        AND type = ANY($3::text[]) AND user_id = ANY($4::bigint[])`,
    [acc, recordId, [...QUEUE_NOTIFICATION_TYPES], userIds]
  )).rows.map((r: { user_id: number | string }) => Number(r.user_id)));
  return userIds.filter((id) => !pending.has(id));
}

function preview(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > PREVIEW_MAX ? `${line.slice(0, PREVIEW_MAX - 1)}…` : line;
}

/**
 * Клиент написал в существующее обращение: вернуть в работу, поднять в
 * списке и сообщить исполнителям, а если их нет — всей линии.
 */
export async function onClientMessage(c: pg.PoolClient, acc: number, recordId: number, text: string): Promise<void> {
  await reopenOnClientReply(c, recordId);
  await c.query('UPDATE records SET updated_at = now() WHERE id = $1', [recordId]);
  const assignees = await assigneeIdsOf(c, recordId);
  const recipients = assignees.length ? assignees : await lineOperators(c, acc, recordId);
  await notifyMany(acc, await withoutUnread(c, acc, recordId, recipients), 'client_message',
    t('Клиент написал в обращение №{id}: «{preview}»', { id: recordId, preview: preview(text) }), recordId, c);
}

export interface TakeResult {
  recordId: number;
  takenBy: number;
  takenAt: string;
  /** Время реакции первого взятия; null — обращение уже брали раньше. */
  reactionSeconds: number | null;
  /** Уже было вашим — ничего не изменилось (повторный клик). */
  alreadyTaken: boolean;
  statusKey: string | null;
  statusName: string | null;
  /** Назначение сохранено, но переход в работу не состоялся. */
  statusWarning: string | null;
}

interface TakeTarget {
  title: string; createdAt: Date; takenAt: Date | null; typeKey: string; statusKey: string | null; active: boolean | null;
  statusName: string | null;
  /** Перенесено из Planfix (data._planfixId): время реакции у него не считается. */
  legacy: boolean;
}

async function lockTicket(c: pg.PoolClient, acc: number, recordId: number): Promise<TakeTarget> {
  const rec = (await c.query(
    `SELECT r.title, r.created_at AS "createdAt", r.taken_at AS "takenAt", ot.key AS "typeKey",
            r.data ? '_planfixId' AS legacy
       FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id
      WHERE r.id = $1 AND r.account_id = $2 AND r.deleted_at IS NULL
      FOR UPDATE OF r`,
    [recordId, acc]
  )).rows[0] as Omit<TakeTarget, 'statusKey' | 'statusName' | 'active'> | undefined;
  if (!rec) throw fail(404, 'Обращение не найдено');
  // Статус читаем ПОСЛЕ блокировки отдельным запросом: в одном запросе с
  // FOR UPDATE соединение со статусами видело бы версию до конкурентной смены
  // (обращение могли закрыть, пока мы ждали блокировку).
  const status = (await c.query(
    `SELECT s.key AS "statusKey", s.name AS "statusName", s.active FROM records r LEFT JOIN statuses s ON s.id = r.status_id WHERE r.id = $1`,
    [recordId]
  )).rows[0] as Pick<TakeTarget, 'statusKey' | 'statusName' | 'active'>;
  const full: TakeTarget = { ...rec, ...status };
  if (full.typeKey !== 'ticket') throw fail(400, 'Взять в работу можно только обращение');
  if (full.active === false) throw fail(409, 'Обращение уже закрыто — переоткройте его, если нужно продолжить');
  return full;
}

/** Исполнитель другой — отказ с именем: обращение уже разбирают. */
async function claimAssignee(c: pg.PoolClient, recordId: number, actorId: number): Promise<boolean> {
  const holders = await assigneeIdsOf(c, recordId);
  if (holders.includes(actorId)) return false;
  if (holders.length) {
    const names = await Promise.all(holders.map((id) => userName(c, id)));
    throw fail(409, `Обращение уже взял в работу: ${names.join(', ')}`);
  }
  await c.query(
    `INSERT INTO record_assignees (record_id, user_id, role) VALUES ($1, $2, 'assignee') ON CONFLICT DO NOTHING`,
    [recordId, actorId]
  );
  await logSystem(c, recordId, actorId, `назначен исполнитель: ${await userName(c, actorId)}`,
    { kind: 'assignee', action: 'added', userId: actorId, role: 'assignee' });
  return true;
}

/** «Новое» → «В работе» от имени взявшего; запрет перехода не отменяет само взятие. */
async function startWork(c: pg.PoolClient, recordId: number, actor: TakeActor): Promise<void> {
  await c.query('SAVEPOINT helpdesk_take');
  try {
    await setStatusInTransaction(c, recordId, 'in_progress', actor.userId, { role: actor.role });
    await c.query('RELEASE SAVEPOINT helpdesk_take');
  } catch (err) {
    await c.query('ROLLBACK TO SAVEPOINT helpdesk_take');
    await c.query('RELEASE SAVEPOINT helpdesk_take');
    lg.warn({ err, recordId }, 'ticket taken but status not changed');
  }
}

export interface TakeActor { userId: number; role: Role }

function takenText(reaction: number | null): string {
  if (reaction == null) return 'взято в работу';
  return reaction < 60 ? 'взято в работу менее чем через минуту' : `взято в работу через ${formatReaction(reaction)}`;
}

/**
 * «Взять в работу»: стать исполнителем (если обращение ничьё), перевести
 * «Новое» → «В работе», запомнить первое взятие (время реакции) и погасить
 * у всей линии уведомления «Новое обращение» — его уже разбирают.
 *
 * Обращение из Planfix (data._planfixId) взять можно, но время реакции у него
 * не пишется. Было (аудит 16.10.2026): у 1 432 перенесённых открытых обращений
 * висела кнопка «Взять в работу», и нажатие записывало реакцию ~867 дней —
 * медиана оператора в «Статистике» становилась бессмысленной. Поступили они в
 * Planfix, а не в эту очередь: реакции на них здесь не было и быть не могло.
 */
export async function takeTicket(recordId: number, actor: TakeActor): Promise<TakeResult> {
  return tx(async (c) => {
    const acc = await accountId();
    const rec = await lockTicket(c, acc, recordId);
    const auditor = (await c.query(
      `SELECT 1 FROM record_assignees WHERE record_id = $1 AND user_id = $2 AND role = 'auditor'`,
      [recordId, actor.userId],
    )).rows.length > 0;
    if (auditor) throw fail(403, t('Роль «наблюдатель» на этой записи — доступно только чтение'));
    const claimed = await claimAssignee(c, recordId, actor.userId);
    const first = rec.takenAt == null && !rec.legacy;
    const alreadyTaken = !claimed && !first;
    const shouldStart = rec.statusKey === 'new' || rec.statusKey == null;
    if (alreadyTaken && !shouldStart) {
      return { recordId, takenBy: actor.userId, takenAt: new Date(rec.takenAt ?? Date.now()).toISOString(),
        reactionSeconds: null, alreadyTaken, statusKey: rec.statusKey, statusName: rec.statusName, statusWarning: null };
    }
    const takenAt = first
      ? ((await c.query(`UPDATE records SET taken_at = now(), taken_by = $2 WHERE id = $1 RETURNING taken_at`,
          [recordId, actor.userId])).rows[0] as { taken_at: Date }).taken_at
      : new Date(rec.takenAt ?? Date.now());
    const reaction = first ? reactionSeconds(rec.createdAt, takenAt) : null;
    if (shouldStart) await startWork(c, recordId, actor);
    const { statusKey, statusName } = shouldStart ? (await c.query(
      `SELECT s.key AS "statusKey", s.name AS "statusName" FROM records r
        LEFT JOIN statuses s ON s.id=r.status_id WHERE r.id=$1`, [recordId],
    )).rows[0] as Pick<TakeTarget, 'statusKey' | 'statusName'> : rec;
    const statusWarning = shouldStart && statusKey !== 'in_progress'
      ? `Вы назначены исполнителем. Перевести обращение в работу не удалось. Текущий статус «${statusName ?? statusKey ?? 'не задан'}».`
      : null;
    if (!alreadyTaken) {
      await logSystem(c, recordId, actor.userId, statusWarning ? 'назначен исполнитель, переход в работу не выполнен' : takenText(reaction),
        { kind: 'taken', userId: actor.userId, reactionSeconds: reaction, statusKey, statusWarning });
    }
    // «Новое обращение» гасим у всей линии — его уже разбирают; свои
    // уведомления очереди по записи — тоже, иначе висящее «Вам назначено»
    // глушило бы все следующие «Клиент написал» (дубли непрочитанного не шлём).
    await c.query(
      `UPDATE notifications SET read_at = now()
        WHERE account_id = $1 AND record_id = $2 AND read_at IS NULL
          AND (type = 'ticket_new' OR (user_id = $3 AND type = ANY($4::text[])))`,
      [acc, recordId, actor.userId, [...QUEUE_NOTIFICATION_TYPES]]
    );
    return { recordId, takenBy: actor.userId, takenAt: new Date(takenAt).toISOString(), reactionSeconds: reaction,
      alreadyTaken, statusKey, statusName, statusWarning };
  });
}
