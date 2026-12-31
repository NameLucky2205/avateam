import type pg from 'pg';
import { t } from '@avateam/shared';
import { transferBlockingLinksInTx } from './blocking-links.js';
import { recomputeRecordCalc } from './calc.js';
import { recomputeSummary } from './data-tags/model.js';
import { moveGitLinks } from './git/links.js';
import { tx } from './db.js';
import { log } from './logger.js';
import { can } from './permissions.js';
import { assertMayHandleTicket } from './helpdesk/rights.js';
import {
  assertMayChangeTask,
  getRecord,
  isRecordAuditor,
  recordActorFacts,
  setStatusInTransaction,
  type Viewer,
} from './records.js';
import { deleteVerdict } from './record-rights.js';
import { hasRestrictedProjectScope } from './dev/project-access.js';

/**
 * Объединение записей: лента, вложения, подзадачи, исполнители и всё, что
 * ссылается на источник, переезжают в целевую запись, источник уходит в
 * Корзину. Всё одной транзакцией и с проверками до неё.
 *
 * Было (маршрут в server.ts): проверялись только видимость, одинаковый тип и
 * роль наблюдателя на источнике. Сотрудник без права удаления (у member его
 * нет по умолчанию) стирал запись навсегда, два обращения разных клиентов
 * сливались — и ответ уходил чужому клиенту (адрес ответа берётся из последнего
 * входящего сообщения), а ссылка на источник как на контрагента давала 500.
 *
 * Было (до 14.10.2026): источник стирался из базы навсегда, связи record_links
 * удалялись каскадом, а запись, на которую ссылались как на клиента, вовсе не
 * объединялась (409). Стало: ссылки на источник (клиент, человек обращения,
 * проект, привязки мессенджеров, письма, связи) переезжают на цель, телефоны и
 * почта дописываются цели, источник уходит в Корзину с пометкой _mergedInto.
 *
 * Было (жучок №172): без права удаления типа «Объединить с записью…» падало
 * с «Недостаточно прав на удаление записи» — дубли было не почистить вовсе.
 * Стало (решение владельца 18.10.2026: «можно поставить на удаление, удалить
 * нельзя»): без права удаления лента, вложения и связи всё равно переезжают
 * в цель, а источник не удаляется, а помечается «На удаление» — удалит его
 * тот, у кого право есть. Для этого нужно право править и источник.
 */

const fail = (status: number, message: string): Error => Object.assign(new Error(message), { status });

/** Поля записи, по которым решается, можно ли объединять. */
export interface MergeSide {
  id: number;
  title: string | null;
  objectTypeKey: string;
  objectTypeName: string;
  counterpartyId: number | null;
  /** Человек обращения (0131). */
  contactId?: number | null;
  /** Родительская запись (быстрая проверка запрета слияния с подзадачей, #468). */
  parentId?: number | null;
}

/** Что стало с источником: в Корзине или помечен «На удаление» (нет права удаления). */
export type MergeSourceFate = 'trashed' | 'delete_requested';
export interface MergeResult { ok: true; targetId: number; movedActions: number; source: MergeSourceFate }

/** Можно ли по содержанию слить source в target: null — можно, иначе причина. */
export function mergeRefusal(source: MergeSide, target: MergeSide): string | null {
  // Слить задачу в контакт: поля исходного типа теряют смысл, а сама задача
  // удаляется — вернуть её нечем.
  if (source.objectTypeKey !== target.objectTypeKey) {
    return `Объединять можно записи одного типа: «${source.objectTypeName}» и «${target.objectTypeName}» — разные`;
  }
  if (source.objectTypeKey === 'goal') return 'Квартальные цели нельзя объединять, у каждой свой результат и состав проектов.';
  // Ответ клиенту уходит по последнему входящему сообщению обращения: после
  // слияния им может оказаться сообщение другого клиента.
  // Клиент обращения — человек (contact_id, 0131), а не его организация.
  if (source.objectTypeKey === 'ticket' && (source.contactId ?? null) !== (target.contactId ?? null)) {
    return 'Нельзя объединить обращения разных клиентов: ответ ушёл бы не тому клиенту. Сначала объедините карточки самих клиентов.';
  }
  if (target.parentId != null && Number(target.parentId) === Number(source.id)) {
    return t('Нельзя объединить запись с её подзадачей: выберите другую целевую запись');
  }
  return null;
}

/**
 * Права и судьба источника: править цель нужно всегда; с правом удаления
 * источник уходит в Корзину, без него — помечается «На удаление», и тогда
 * нужно право править источник (из него уезжает всё содержимое).
 */
async function mergeSourceFate(source: MergeSide, target: MergeSide, viewer: Viewer): Promise<MergeSourceFate> {
  const [watchesSource, watchesTarget] = await Promise.all([
    isRecordAuditor(source.id, viewer.userId), isRecordAuditor(target.id, viewer.userId),
  ]);
  if (watchesSource || watchesTarget) {
    throw fail(403, 'Роль «наблюдатель» на одной из записей — доступно только чтение');
  }
  if (!(await can(target.objectTypeKey, viewer.role, 'edit'))) {
    throw fail(403, 'Недостаточно прав: редактирование записей этого типа запрещено');
  }
  // Цель меняется — правило задачи (админ, постановщик, исполнитель).
  await assertMayChangeTask(target.id, viewer.userId);
  // При объединении источник закрывается, а его исполнители добавляются
  // к цели. Проверяем оба исходных состава до выбора способа удаления (#91).
  if (source.objectTypeKey === 'ticket') await assertMayHandleTicket(source.id, viewer);
  if (target.objectTypeKey === 'ticket') await assertMayHandleTicket(target.id, viewer);
  // В Корзину источник уходит по тем же правилам, что при удалении: задачу —
  // только её постановщик или администратор (жучок №231), иначе слияние было
  // бы обходным путём удалить чужую задачу.
  if (await can(source.objectTypeKey, viewer.role, 'delete')) {
    const facts = await recordActorFacts(source.id, viewer.userId);
    const verdict = facts
      ? deleteVerdict({ ...facts.actor, accountRole: viewer.role }, { isTask: facts.typeKey === 'task', canDeleteType: true })
      : { ok: true };
    if (verdict.ok) return 'trashed';
  }
  if (!(await can(source.objectTypeKey, viewer.role, 'edit'))) {
    throw fail(403, 'Недостаточно прав: редактирование записей этого типа запрещено');
  }
  await assertMayChangeTask(source.id, viewer.userId);
  return 'delete_requested';
}

/** Кто ссылается на источник через внешний ключ без ON DELETE — по имени ограничения. */
const REFERENCED_AS: Readonly<Record<string, string>> = {
  records_counterparty_id_fkey: 'другие записи как на контрагента',
  records_project_id_fkey: 'другие записи как на проект',
  records_parent_id_fkey: 'подзадачи как на родителя',
};

/** Нарушение внешнего ключа при удалении источника → 409 для человека; иное — null. */
export function mergeReferenceError(error: unknown): Error | null {
  const pgError = error as { code?: unknown; constraint?: unknown } | null;
  if (pgError?.code !== '23503') return null;
  const what = REFERENCED_AS[String(pgError.constraint ?? '')] ?? 'другие данные';
  return fail(409, `Нельзя объединить: на запись ссылаются ${what}. Сначала перенесите эти ссылки на целевую запись.`);
}

/** Строка в ленте и истории цели: что присоединили. */
function mergeText(source: MergeSide): string {
  const title = (source.title ?? '').trim().slice(0, 200);
  return `присоединил запись #${source.id}${title ? ` «${title}»` : ''}`;
}

/** Всё, что ссылается на источник, теперь ссылается на цель. */
async function moveReferences(c: pg.PoolClient, sourceId: number, targetId: number): Promise<void> {
  await c.query('UPDATE records SET counterparty_id=$2 WHERE counterparty_id=$1 AND id<>$2', [sourceId, targetId]);
  await c.query('UPDATE records SET contact_id=$2 WHERE contact_id=$1 AND id<>$2', [sourceId, targetId]);
  await c.query('UPDATE records SET project_id=$2 WHERE project_id=$1 AND id<>$2', [sourceId, targetId]);
  await c.query('UPDATE channel_identities SET contact_id=$2 WHERE contact_id=$1', [sourceId, targetId]);
  await c.query('UPDATE email_messages SET contact_id=$2 WHERE contact_id=$1', [sourceId, targetId]);
  // Документы 1С клиента и карточки: без этого счета и оплаты дубля пропадали
  // из денег клиента вместе с ним (дубли ИНН, 14.10.2026).
  await c.query('UPDATE document_workflow_external_documents SET counterparty_id=$2 WHERE counterparty_id=$1', [sourceId, targetId]);
  await c.query('UPDATE document_workflow_external_documents SET record_id=$2 WHERE record_id=$1', [sourceId, targetId]);
  await c.query('UPDATE document_workflow_external_documents SET manual_record_id=$2 WHERE manual_record_id=$1', [sourceId, targetId]);
  await c.query('UPDATE document_workflow_cases SET contact_id=$2 WHERE contact_id=$1', [sourceId, targetId]);
  // Условия документооборота — одна строка на карточку: у цели свои важнее.
  await c.query(
    `UPDATE document_workflow_cases SET record_id=$2 WHERE record_id=$1
        AND NOT EXISTS (SELECT 1 FROM document_workflow_cases WHERE record_id=$2)`, [sourceId, targetId]);
  // У карточки в реестре договоров не более одного номера (contract_register_record_uq):
  // переносим на цель, только если у цели ещё нет собственной записи в реестре.
  await c.query(
    `UPDATE contract_register SET record_id=$2 WHERE record_id=$1
        AND NOT EXISTS (SELECT 1 FROM contract_register WHERE record_id=$2)`, [sourceId, targetId]);
  // Ссылки взысканий (CRM collections), привязок общения и сверок документов.
  await c.query('UPDATE crm_collections SET record_id=$2 WHERE record_id=$1', [sourceId, targetId]);
  await c.query('UPDATE crm_collections SET task_id=$2 WHERE task_id=$1', [sourceId, targetId]);
  await c.query('UPDATE communication_links SET contact_id=$2 WHERE contact_id=$1', [sourceId, targetId]);
  await c.query('UPDATE communication_links SET record_id=$2 WHERE record_id=$1', [sourceId, targetId]);
  await c.query('UPDATE document_comparisons SET record_id=$2 WHERE record_id=$1', [sourceId, targetId]);
  for (const [table, column] of [['documents', 'record_id'], ['calendar_events', 'record_id'], ['time_entries', 'record_id'],
    ['boards', 'project_id'], ['channel_bots', 'project_id']] as const) {
    await c.query(`UPDATE ${table} SET ${column}=$2 WHERE ${column}=$1`, [sourceId, targetId]);
  }
  // Коммиты, ветки и MR задачи (git_links, GitLab #163) — тоже к цели.
  await moveGitLinks(c, sourceId, targetId);
  // Связи: без петель на саму цель и без дублей уже существующих; блокировки переносим с проверкой на цикл (GitLab #407).
  await c.query(
    `UPDATE record_links l SET from_id = CASE WHEN l.from_id = $1 THEN $2 ELSE l.from_id END,
                               to_id = CASE WHEN l.to_id = $1 THEN $2 ELSE l.to_id END
      WHERE (l.from_id = $1 OR l.to_id = $1)
        AND l.kind NOT IN ('blocks', 'depends')
        AND NOT (l.from_id = $2 OR l.to_id = $2)
        AND NOT EXISTS (SELECT 1 FROM record_links d
                         WHERE d.kind = l.kind
                           AND d.from_id = CASE WHEN l.from_id = $1 THEN $2 ELSE l.from_id END
                           AND d.to_id = CASE WHEN l.to_id = $1 THEN $2 ELSE l.to_id END)`,
    [sourceId, targetId]);
  await transferBlockingLinksInTx(c, sourceId, targetId, 'move');
}

/**
 * Пустые поля цели заполняются из источника: ИНН, КПП, адрес, код клиента
 * дубля не теряются. Заполненное у цели не трогаем; служебные поля
 * (_planfix*, _dadata…) не переносим — они описывают сам источник.
 */
async function fillEmptyFields(c: pg.PoolClient, sourceId: number, targetId: number): Promise<void> {
  await c.query(
    `UPDATE records t SET data = t.data || COALESCE((
        SELECT jsonb_object_agg(e.key, e.value) FROM jsonb_each(s.data) e
         WHERE left(e.key, 1) <> '_' AND e.value NOT IN ('null'::jsonb, '""'::jsonb, '[]'::jsonb, '{}'::jsonb)
           AND (NOT t.data ? e.key OR t.data->e.key IN ('null'::jsonb, '""'::jsonb, '[]'::jsonb, '{}'::jsonb))
      ), '{}'::jsonb)
       FROM records s WHERE t.id = $2 AND s.id = $1`,
    [sourceId, targetId]);
}

/**
 * Телефоны и почта источника — цели: иначе следующее сообщение клиента с
 * номером дубля снова заведёт дубль. Пустое у цели — заполняем, иначе
 * дописываем в «Телефоны» номера, которых у цели ещё нет (по ключу телефона).
 */
async function mergeContactData(c: pg.PoolClient, sourceId: number, targetId: number): Promise<void> {
  await c.query(
    `UPDATE records t SET data = t.data
        || CASE WHEN COALESCE(t.data->>'phone', '') = '' AND COALESCE(s.data->>'phone', '') <> ''
                THEN jsonb_build_object('phone', s.data->>'phone') ELSE '{}'::jsonb END
        || CASE WHEN COALESCE(t.data->>'email', '') = '' AND COALESCE(s.data->>'email', '') <> ''
                THEN jsonb_build_object('email', s.data->>'email') ELSE '{}'::jsonb END
        || CASE WHEN COALESCE(t.data->>'phone', '') <> '' AND COALESCE(s.data->>'phone', '') <> ''
                 AND NOT (phone_keys(s.data->>'phone') <@ (phone_keys(t.data->>'phone') || phone_keys(t.data->>'phones')))
                THEN jsonb_build_object('phones', btrim(concat_ws(', ', NULLIF(t.data->>'phones', ''), s.data->>'phone'), ', '))
                ELSE '{}'::jsonb END
       FROM records s WHERE t.id = $2 AND s.id = $1`,
    [sourceId, targetId]);
}

/**
 * Источник без права удаления: остаётся на месте, но помечен «На удаление»
 * (0175) — и в его ленте сказано, куда всё переехало.
 */
async function requestSourceDeletion(c: pg.PoolClient, sourceId: number, targetId: number, actorId: number): Promise<void> {
  await c.query(
    `UPDATE records SET data = data || jsonb_build_object('_mergedInto', $2::bigint),
            delete_requested_at = COALESCE(delete_requested_at, now()),
            delete_requested_by = CASE WHEN delete_requested_at IS NULL THEN $3::bigint ELSE delete_requested_by END
      WHERE id = $1`,
    [sourceId, targetId, actorId]);
  await c.query(
    `INSERT INTO record_actions (record_id, author_id, type, text, payload)
     VALUES ($1, $2, 'system', $3, $4::jsonb)`,
    [sourceId, actorId, `присоединил запись к #${targetId} и поставил её на удаление`,
      JSON.stringify({ kind: 'delete_request', action: 'set', mergedInto: targetId })]);
}

/**
 * Влитое обращение закрывается и уходит из очереди и SLA.
 *
 * Было (GitLab #90): без права удаления источник только помечался «На
 * удаление» и оставался «Новым» — в Очереди, в «Активных», со сроком «Ответить
 * до» и с будущей эскалацией руководителям за обращение, которого уже нет. С
 * правом удаления он уходил в Корзину тоже «Новым», и срок SLA продолжал тикать.
 *
 * Стало: источник-обращение переводится в завершающий статус набора («Закрыто»,
 * иначе последний неактивный) служебным переходом — без уведомлений и мимо графа
 * процесса, — а сроки SLA и эскалации гаснут. Уже закрытое не трогаем, но сроки
 * гасим всё равно.
 */
async function closeMergedTicket(c: pg.PoolClient, source: MergeSide, actorId: number): Promise<void> {
  if (source.objectTypeKey !== 'ticket') return;
  const row = (await c.query(
    `SELECT cur.active AS "isOpen", fin.key AS "finalKey"
       FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id
       LEFT JOIN statuses cur ON cur.id = r.status_id
       LEFT JOIN LATERAL (
         SELECT s.key FROM statuses s
          WHERE s.status_set_id = ot.status_set_id AND s.active = false
          ORDER BY (s.key = 'closed') DESC, s.position DESC, s.id DESC
          LIMIT 1
       ) fin ON true
      WHERE r.id = $1`,
    [source.id])).rows[0] as { isOpen: boolean | null; finalKey: string | null } | undefined;
  if (row?.finalKey && row.isOpen !== false) {
    await setStatusInTransaction(c, source.id, row.finalKey, actorId, { silent: true, system: true });
  }
  await c.query(
    'UPDATE records SET sla_deadline_at = NULL, sla_escalate_at = NULL WHERE id = $1', [source.id]);
}

const lg = log('records-merge');

/** Перенос всего, что есть у источника, в цель и удаление (или пометка) источника. */
async function moveIntoTarget(
  c: pg.PoolClient, source: MergeSide, targetId: number, actorId: number, fate: MergeSourceFate,
): Promise<{ movedActions: number; movedDataTags: boolean }> {
  const sourceId = source.id;
  if (source.objectTypeKey === 'contact') {
    // updateMeeting сначала блокирует встречу, затем контакты. Сохраняем тот же порядок
    // для встреч, у которых moveReferences будет менять ссылку на исходный контакт.
    await c.query('SELECT id FROM calendar_events WHERE record_id=$1 ORDER BY id FOR UPDATE', [sourceId]);
    // Сохранение участников встречи берёт FOR SHARE. Ждём его до переноса ответов,
    // чтобы следующий запрос уже видел все подтверждённые изменения обеих карточек.
    const live = await c.query(
      `SELECT id FROM records WHERE id IN ($1, $2)
         AND deleted_at IS NULL AND delete_requested_at IS NULL
       ORDER BY id FOR NO KEY UPDATE`, [sourceId, targetId]);
    if (live.rowCount !== 2) throw fail(409, 'Один из контактов уже удалён или объединён. Обновите список дублей.');
  }
  // Запрет объединения записи с любым её потомком (GitLab #468): иначе перенос
  // parent_id сделает цель родителем самой себя или создаст цикл в дереве.
  const descendant = await c.query(
    `WITH RECURSIVE ancestors(id, parent_id, path) AS (
       SELECT id, parent_id, ARRAY[id]
         FROM records
        WHERE id = $2
       UNION ALL
       SELECT r.id, r.parent_id, a.path || r.id
         FROM records r
         JOIN ancestors a ON r.id = a.parent_id
        WHERE NOT (r.id = ANY(a.path))
     )
     SELECT 1 FROM ancestors WHERE id = $1 LIMIT 1`,
    [sourceId, targetId],
  );
  if ((descendant.rowCount ?? 0) > 0 || descendant.rows.length > 0) {
    throw fail(400, t('Нельзя объединить запись с её подзадачей: выберите другую целевую запись'));
  }
  /*
   * Перенесённое действие помнит, откуда пришло (GitLab #99).
   *
   * Было: UPDATE только меняло record_id, и в ленте цели «сменил статус: Новая
   * → Обработка» и «новая сделка зарегистрирована» источника стояли рядом со
   * своими — история читалась как двойная история самой цели. Метка
   * mergedFrom — первая: при цепочке A→B→C действие A остаётся «из A».
   */
  const actions = await c.query(
    `UPDATE record_actions
        SET record_id = $2,
            payload = jsonb_build_object('mergedFrom', $1::bigint) || COALESCE(payload, '{}'::jsonb)
      WHERE record_id = $1`,
    [sourceId, targetId]);
  // Строки меток данных переезжают на цель вместе с record_actions (GitLab #510),
  // иначе action_id рассогласуется, а при очистке Корзины строки удаляются каскадом.
  const movedTags = await c.query<{ dataTagId: number | string }>(
    `UPDATE data_tag_entries
        SET record_id = $2, updated_at = now()
      WHERE record_id = $1
      RETURNING data_tag_id AS "dataTagId"`,
    [sourceId, targetId],
  );
  await c.query('DELETE FROM data_tag_summaries WHERE record_id = $1', [sourceId]);
  const affectedTagIds = [...new Set(movedTags.rows.map((r) => Number(r.dataTagId)))].sort((a, b) => a - b);
  for (const dataTagId of affectedTagIds) {
    await recomputeSummary(c, dataTagId, targetId);
  }
  // У вложений есть уникальность (запись, источник, внешний id): если один и тот
  // же файл висит на обеих записях, перенос упал бы и отменил всё объединение.
  // Поэтому сначала убираем из источника то, что в цели уже есть.
  await c.query(
    `DELETE FROM record_attachments a
      WHERE a.record_id = $1 AND a.external_id IS NOT NULL
        AND EXISTS (SELECT 1 FROM record_attachments b
                     WHERE b.record_id = $2 AND b.source = a.source AND b.external_id = a.external_id)`,
    [sourceId, targetId]);
  await c.query('UPDATE record_attachments SET record_id=$2 WHERE record_id=$1', [sourceId, targetId]);
  await c.query('UPDATE records SET parent_id=$2 WHERE parent_id=$1 AND id<>$2', [sourceId, targetId]);
  // Исполнителей переносим без дублей: у целевой записи они могут уже быть.
  // В порядке назначения: перенесённые встают за исполнителями целевой записи
  // тем же строем, отвечающим остаётся первый у целевой (миграция 0303).
  await c.query(
    `INSERT INTO record_assignees (record_id, user_id, role)
     SELECT $2, user_id, role FROM record_assignees WHERE record_id=$1 ORDER BY assigned_seq
     ON CONFLICT DO NOTHING`, [sourceId, targetId]);
  await c.query('DELETE FROM record_assignees WHERE record_id=$1', [sourceId]);
  await moveReferences(c, sourceId, targetId);
  if (source.objectTypeKey === 'contact') {
    // Сохраняем явный ответ основной карточки. Если ответа ещё нет, берём его из дубля.
    await c.query(
      `WITH moved AS (
         DELETE FROM crm_meeting_contacts WHERE contact_id=$1
         RETURNING account_id, meeting_id, response
       )
       INSERT INTO crm_meeting_contacts (account_id, meeting_id, contact_id, response)
       SELECT account_id, meeting_id, $2, response FROM moved
       ON CONFLICT (account_id, meeting_id, contact_id) DO UPDATE SET response=EXCLUDED.response
       WHERE crm_meeting_contacts.response='pending'`,
      [sourceId, targetId]);
  }
  // Сначала почта и телефоны (дописать к имеющимся), затем пустые поля.
  await mergeContactData(c, sourceId, targetId);
  await fillEmptyFields(c, sourceId, targetId);
  await closeMergedTicket(c, source, actorId);
  // Источник — в Корзину с пометкой, куда присоединён: вернуть можно, а
  // зачистка через 30 дней уберёт его, когда ссылок на него уже нет.
  // Без права удаления — остаётся, помеченный «На удаление».
  if (fate === 'trashed') {
    await c.query(
      `UPDATE records SET deleted_at = now(), data = data || jsonb_build_object('_mergedInto', $2::bigint) WHERE id = $1`,
      [sourceId, targetId]);
  } else {
    await requestSourceDeletion(c, sourceId, targetId, actorId);
  }
  // След в истории цели: источника больше нет, и без этой строки не узнать,
  // откуда в ленте чужие сообщения.
  await c.query(
    `INSERT INTO record_actions (record_id, author_id, type, text, payload)
     VALUES ($1, $2, 'system', $3, $4::jsonb)`,
    [targetId, actorId, mergeText(source), JSON.stringify({ kind: 'merge', fromId: sourceId })]);
  return { movedActions: actions.rowCount ?? 0, movedDataTags: affectedTagIds.length > 0 };
}

/** Объединить запись sourceId с targetId от имени viewer. */
export async function mergeRecords(sourceId: number, targetId: number, viewer: Viewer): Promise<MergeResult> {
  if (!Number.isSafeInteger(targetId) || targetId <= 0 || targetId === sourceId) {
    throw fail(400, 'Укажите другую запись для объединения');
  }
  const [source, target] = await Promise.all([getRecord(sourceId, viewer), getRecord(targetId, viewer)]);
  if (!source || !target) throw fail(404, 'Запись не найдена');
  const fate = await mergeSourceFate(source as MergeSide, target as MergeSide, viewer);
  if ((await Promise.all([hasRestrictedProjectScope(sourceId), hasRestrictedProjectScope(targetId)])).some(Boolean)) {
    throw fail(400, 'Объединение записей закрытого проекта недоступно: оно может изменить видимость данных');
  }
  const refusal = mergeRefusal(source as MergeSide, target as MergeSide);
  if (refusal) throw fail(400, refusal);
  try {
    const { movedActions, movedDataTags } = await tx((c) =>
      moveIntoTarget(c, source as MergeSide, targetId, viewer.userId, fate),
    );
    if (movedDataTags) {
      await recomputeRecordCalc(targetId).catch((err) =>
        lg.warn({ err, targetId }, 'records-merge: не удалось пересчитать вычисляемые поля цели после переноса меток данных'),
      );
    }
    return { ok: true, targetId, movedActions, source: fate };
  } catch (error) {
    throw mergeReferenceError(error) ?? error;
  }
}
