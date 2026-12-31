import { intlLocale, isIssuedInvoice, isLegacyOnecInvoice, receivableAge, agingSummary, type ReceivableInvoice, type WorkflowHomeCase, remainingReceivable, zonedDateStart, zonedParts, type WorkflowHomeInvoice, type WorkflowInvoice } from '@avateam/shared';
import { pool, tx, type Db } from '../db.js';
import { CAN_BE_ASSIGNEE_SQL } from '../assignee-validation.js';
import { accountId, accountTimezone } from '../metamodel.js';
import { recordReadScopeSql, type Viewer } from '../records/scope.js';
import { can } from '../permissions.js';
import { notifyMany } from '../notifications.js';
import { emit } from '../events.js';
import { caseDetail, requireCase } from '../document-workflows/model.js';
import { workflowHome } from '../document-workflows/home.js';
import { hasPermissionRole, runWithActorPermissions } from '../permission-context.js';

export type CollectionStage = 'none' | 'reminder' | 'claim' | 'court' | 'written_off';
export type CollectionAction = Exclude<CollectionStage, 'none' | 'written_off'> | 'writeoff' | 'restore';
function fail(message: string, status = 400): never { throw Object.assign(new Error(message), { status }); }
export const collectionStageNames: Record<CollectionStage, string> = { none: 'Не начато', reminder: 'Напоминание', claim: 'Претензия', court: 'Подготовка к суду', written_off: 'Списано в ERP' };
export function nextCollectionStage(current: CollectionStage, requested: CollectionAction): CollectionStage {
  if (requested === 'writeoff') { if (current === 'written_off') fail('Списание уже оформлено — сначала отмените его', 409); return 'written_off'; }
  const next: Partial<Record<CollectionStage, string>> = { none: 'reminder', reminder: 'claim', claim: 'court' };
  if (next[current] !== requested) fail('Этап взыскания изменился или нарушен порядок — обновите карточку', 409);
  return requested as CollectionStage;
}
function todayIn(timezone: string): string {
  const p = zonedParts(new Date(), timezone); return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}
interface State { invoice_id: number; stage: CollectionStage; revision: number; task_id: number | null; writeoff_amount: string | number; reason: string | null; }
export async function collectionCase(recordId: number, viewer: Viewer) {
  return runWithActorPermissions(viewer.userId, () => collectionCaseInPermissionContext(recordId, viewer));
}

async function collectionCaseInPermissionContext(recordId: number, viewer: Viewer) {
  const detail = await caseDetail(recordId, viewer);
  const ids = detail.invoices.filter(invoice => invoice.match === 'contract' && isIssuedInvoice(invoice.state)).map(invoice => invoice.id);
  const params: unknown[] = [await accountId(), ids];
  const states = ids.length ? (await pool.query(`SELECT c.invoice_id,c.stage,c.revision,c.reason,c.writeoff_amount,r.id AS task_id
    FROM crm_collections c LEFT JOIN records r ON r.id=c.task_id AND r.account_id=c.account_id
      AND c.stage<>'written_off' AND r.deleted_at IS NULL ${recordReadScopeSql(viewer, params)}
    WHERE c.account_id=$1 AND c.invoice_id=ANY($2::bigint[])`, params)).rows as State[] : [];
  const byId = new Map(states.map(state => [Number(state.invoice_id), state]));
  const today = todayIn(await accountTimezone());
  return { recordId, title: detail.record.title, today,
    invoices: detail.invoices.filter(invoice => ids.includes(invoice.id)).map(invoice => {
      const state = byId.get(invoice.id);
      const remaining = remainingReceivable(invoice.amount, invoice.paidAmount, invoice.writtenOffAmount);
      const age = receivableAge(invoice.dueAt, today);
      const canCollect = remaining != null && remaining >= 0.5 && age != null && age > 0
        && !invoice.ownerClosed && !isLegacyOnecInvoice(invoice) && state?.stage !== 'written_off';
      return { ...invoice, remaining, age, canCollect,
        collection: { stage: state?.stage ?? 'none', revision: state?.revision ?? 0, taskId: state?.task_id ?? null, reason: state?.reason ?? null, writtenOffAmount: Number(state?.writeoff_amount ?? 0) } };
    }),
    recipient: typeof detail.party?.fields.email === 'string' ? detail.party.fields.email : '',
    canEdit: detail.capabilities?.canEdit === true,
    mayWriteOff: viewer.role === 'owner' || (viewer.role === 'admin' && !hasPermissionRole()) };
}

export interface CollectionInput { action: CollectionAction; revision: number; assigneeId?: number; dueAt?: string; reason?: string; }
function deadline(raw: string | undefined, timezone: string): string {
  if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) fail('Укажите срок задачи взыскания');
  const day = new Date(`${raw}T00:00:00Z`);
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== raw) fail('Укажите существующую дату срока');
  const nextDay = new Date(day.getTime() + 86400000);
  return new Date(zonedDateStart(timezone, nextDay.getUTCFullYear(), nextDay.getUTCMonth() + 1, nextDay.getUTCDate()).getTime() - 60000).toISOString();
}
export function collectionLetter(stage: string, number: string, remaining: number, currency: string): { subject: string; text: string } {
  const amount = remaining.toLocaleString(intlLocale(), { maximumFractionDigits: 2 });
  const subject = `${stage === 'claim' ? 'Претензия по оплате' : stage === 'court' ? 'Урегулирование задолженности' : 'Напоминание об оплате'} счёта № ${number}`;
  return { subject, text: `Добрый день!\n\nПо нашим данным, по счёту № ${number} остаётся задолженность ${amount} ${currency}. Просим проверить оплату и сообщить планируемую дату погашения. Если платёж уже выполнен, направьте подтверждение для сверки.\n\n${stage === 'claim' ? 'Просим письменно ответить на обращение. Условия и срок оплаты необходимо сверить с договором перед отправкой претензии.\n\n' : ''}Спасибо!` };
}

function writeoffFacts(invoice: WorkflowInvoice): string {
  return JSON.stringify([invoice.amount, invoice.paidAmount, invoice.writtenOffAmount ?? 0,
    invoice.currency, invoice.dueAt, invoice.issuedAt, invoice.state, invoice.caseId,
    invoice.ownerClosed ?? false, invoice.syncedAt, invoice.externalContractId]);
}

async function assertWriteoffUnchanged(db: Db, account: number, recordId: number, invoice: WorkflowInvoice, viewer: Viewer): Promise<void> {
  // Полный импорт 1С всегда обновляет и эту строку счёта, даже когда меняются
  // только поступления договора. Lock сериализует их с отдельным списанием ERP.
  const locked = (await db.query(`SELECT id,record_id FROM document_workflow_external_documents
    WHERE account_id=$1 AND id=$2 AND kind='invoice' FOR UPDATE`, [account, invoice.id])).rows[0];
  const owners = [...new Set([recordId, invoice.caseId ?? recordId])].sort((a, b) => a - b);
  if (!locked || Number(locked.record_id ?? recordId) !== (invoice.caseId ?? recordId)) {
    fail('Счёт изменился после проверки. Обновите карточку перед списанием', 409);
  }
  const records = (await db.query(`SELECT id FROM records WHERE account_id=$1 AND id=ANY($2::bigint[])
    AND deleted_at IS NULL ORDER BY id FOR UPDATE`, [account, owners])).rows;
  if (records.length !== owners.length) fail('Карточка счёта изменилась. Обновите её перед списанием', 409);
  // Повторный общий расчёт включает paid_amount, распределённые поступления
  // договора, текущий срок оплаты и завершённость владельца счёта.
  const current = (await collectionCase(recordId, viewer)).invoices.find(item => item.id === invoice.id);
  if (!current || writeoffFacts(current) !== writeoffFacts(invoice)) {
    fail('Сумма, оплаты или срок счёта изменились. Обновите карточку перед списанием', 409);
  }
}
export async function advanceCollection(recordId: number, invoiceId: number, viewer: Viewer, input: CollectionInput) {
  return runWithActorPermissions(viewer.userId, () => advanceCollectionInPermissionContext(recordId, invoiceId, viewer, input));
}

async function advanceCollectionInPermissionContext(recordId: number, invoiceId: number, viewer: Viewer, input: CollectionInput) {
  const record = await requireCase(recordId, viewer, true);
  const currentView = await collectionCase(recordId, viewer);
  const invoice = currentView.invoices.find(item => item.id === invoiceId);
  if (!invoice) fail('Счёт этой сделки или договора не найден', 404);
  const collectionRecordId = invoice.caseId ?? recordId;
  if (collectionRecordId !== recordId) await requireCase(collectionRecordId, viewer, true);
  if (input.action !== 'restore' && !invoice.canCollect) fail('Взыскание доступно для просроченного счёта с подтверждённым остатком. Остальные счета сначала сверьте с 1С');
  const writeoff = input.action === 'writeoff' || input.action === 'restore';
  if (writeoff && !currentView.mayWriteOff) fail('Списание и отмена списания доступны администратору', 403);
  if (writeoff && (!input.reason || input.reason.trim().length < 3)) fail('Укажите основание списания или его отмены');
  if (!writeoff && !await can('task', viewer.role, 'create')) fail('Недостаточно прав для создания задачи взыскания', 403);
  const acc = await accountId();
  const dueAt = writeoff ? null : deadline(input.dueAt, await accountTimezone());
  if (!writeoff) {
    if (!input.assigneeId) fail('Выберите исполнителя задачи взыскания');
    const user = await pool.query(
      `SELECT 1 FROM users WHERE id=$1 AND account_id=$2 AND status='active' AND type='user' AND ${CAN_BE_ASSIGNEE_SQL}`,
      [input.assigneeId, acc],
    );
    if (!user.rowCount) fail('Выберите действующего исполнителя вашего аккаунта');
  }
  const letter = writeoff ? null : collectionLetter(input.action, invoice.number, invoice.remaining ?? 0, invoice.currency ?? '(валюта не указана)');
  await tx(async db => {
    if (input.action === 'writeoff') await assertWriteoffUnchanged(db, acc, recordId, invoice, viewer);
    await db.query('INSERT INTO crm_collections(account_id,invoice_id,record_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING', [acc, invoiceId, collectionRecordId]);
    const state = (await db.query('SELECT * FROM crm_collections WHERE account_id=$1 AND invoice_id=$2 FOR UPDATE', [acc, invoiceId])).rows[0];
    if (Number(state.revision) !== input.revision) fail('Этап уже изменён — обновите карточку', 409);
    if (Number(state.record_id) !== collectionRecordId) {
      // Если счёт уже привязан к целевой карточке (напр. после прежней перепривязки
      // договора 1С до #554), выравниваем crm_collections.record_id вместо вечной 409.
      const currentInvoice = (await db.query(
        `SELECT record_id FROM document_workflow_external_documents WHERE account_id=$1 AND id=$2 AND kind='invoice'`,
        [acc, invoiceId],
      )).rows[0];
      if (!currentInvoice || currentInvoice.record_id == null || Number(currentInvoice.record_id) !== collectionRecordId) {
        fail('Этап уже изменён — обновите карточку', 409);
      }
    }
    let stage: CollectionStage; let taskId: number | null = null;
    if (input.action === 'restore') {
      if (state.stage !== 'written_off') fail('Этот счёт не списан', 409);
      stage = state.writeoff_previous_stage ?? 'none';
    } else stage = nextCollectionStage(state.stage, input.action);
    if (letter) {
      const type = (await db.query("SELECT ot.id,(SELECT s.id FROM statuses s WHERE s.status_set_id=ot.status_set_id ORDER BY s.is_initial DESC,s.position,s.id LIMIT 1) AS status_id FROM object_types ot WHERE ot.account_id=$1 AND ot.key='task'", [acc])).rows[0];
      if (!type) fail('Тип задач не установлен', 503);
      const title = `${collectionStageNames[stage]}: счёт № ${invoice.number} · ${record.title}`.slice(0, 500);
      taskId = Number((await db.query(`INSERT INTO records(account_id,object_type_id,title,status_id,parent_id,counterparty_id,author_id,due_at,data)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb) RETURNING id`, [acc,type.id,title,type.status_id,recordId,record.counterpartyId ?? null,viewer.userId,dueAt,JSON.stringify({ _collection: { invoiceId, stage } })])).rows[0].id);
      await db.query("INSERT INTO record_assignees(record_id,user_id,role) VALUES($1,$2,'assignee')", [taskId,input.assigneeId]);
      await db.query("INSERT INTO record_actions(record_id,author_id,type,text) VALUES($1,$2,'comment',$3)", [taskId,viewer.userId,`${input.reason?.trim() ?? ''}\n\nЧерновик обращения:\n${letter.subject}\n\n${letter.text}`]);
      await emit(db, { accountId: acc, aggregateType: 'record', aggregateId: taskId, type: 'record.created',
        payload: { objectTypeKey: 'task', collection: { invoiceId, stage } }, actorId: viewer.userId });
      await notifyMany(acc, [input.assigneeId!], 'assigned', title, taskId, db);
    }
    // Списание временно скрывает предыдущую задачу. При отмене та же связь снова доступна.
    await db.query(`UPDATE crm_collections SET record_id=$10,stage=$3,revision=revision+1,task_id=CASE WHEN $5 OR $7 THEN task_id ELSE $4 END,
      writeoff_previous_stage=CASE WHEN $5 THEN stage ELSE writeoff_previous_stage END,
      writeoff_amount=CASE WHEN $5 THEN $6::numeric WHEN $7 THEN 0 ELSE writeoff_amount END,
      reason=$8,updated_by=$9,updated_at=now() WHERE account_id=$1 AND invoice_id=$2`,
      [acc,invoiceId,stage,taskId,input.action==='writeoff',invoice.remaining,input.action==='restore',input.reason?.trim() ?? null,viewer.userId,collectionRecordId]);
    await db.query("INSERT INTO record_actions(record_id,author_id,type,text) VALUES($1,$2,'system',$3)", [recordId,viewer.userId,
      `${input.action === 'restore' ? 'Отменено списание ERP' : collectionStageNames[stage]} по счёту № ${invoice.number}${input.action==='writeoff' ? `: ${invoice.remaining} ${invoice.currency}. Данные 1С не изменены.` : ''}${taskId ? ` · задача #${taskId}` : ''}${input.reason ? ` · ${input.reason.trim()}` : ''}`]);
  });
  const fresh = await collectionCase(recordId, viewer);
  const updated = fresh.invoices.find(item => item.id === invoiceId);
  const valid = updated?.canCollect && updated.collection.revision === input.revision + 1
    && updated.collection.stage === input.action && updated.remaining === invoice.remaining
    && updated.number === invoice.number && updated.currency === invoice.currency;
  return { ...fresh, letter: valid ? letter : null };
}

export { agingSummary };

type Assignment = Pick<WorkflowHomeCase, 'id' | 'assignees' | 'moneyOfContracts'>;

/** Один счёт входит только в одну группу. Берём исполнителей видимой карточки,
 * а если их нет — объединяем назначения видимых сделок этого договора по ID. */
export function reportInvoices(invoices: readonly WorkflowHomeInvoice[], cases: readonly Assignment[]): ReceivableInvoice[] {
  const direct = new Map(cases.map(item => [item.id, item]));
  const linked = new Map<number, Map<number, Assignment['assignees'][number]>>();
  for (const item of cases) {
    for (const contract of item.moneyOfContracts ?? []) {
      const people = linked.get(contract) ?? new Map<number, Assignment['assignees'][number]>();
      for (const person of item.assignees) people.set(person.id, person);
      linked.set(contract, people);
    }
  }
  return invoices.map(invoice => {
    const id = invoice.caseId;
    const owner = id == null ? undefined : direct.get(id);
    const fallback = id == null ? undefined : linked.get(id);
    const people = owner?.assignees.length ? owner.assignees : Array.from(fallback?.values() ?? []);
    return { ...invoice, openCaseId: owner?.id ?? null,
      responsible: people.length > 1 ? 'multiple' : people[0] ?? null };
  });
}

export async function receivablesReport(viewer: Viewer) {
  return runWithActorPermissions(viewer.userId, () => receivablesReportInPermissionContext(viewer));
}

async function receivablesReportInPermissionContext(viewer: Viewer) {
  const home = await workflowHome(viewer, viewer.role === 'owner' || viewer.role === 'admin' ? 'all' : 'mine');
  const today = todayIn(await accountTimezone());
  return { today, currencies: agingSummary(home.invoices, today), invoices: reportInvoices(home.invoices, home.cases),
    truncated: Object.values(home.truncated).some(count => count > 0) || home.invoices.length >= 4000 };
}
