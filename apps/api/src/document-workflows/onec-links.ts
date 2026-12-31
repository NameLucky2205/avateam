import type { RecordCreate } from '@avateam/shared';
import { pool, tx } from '../db.js';
import { can } from '../permissions.js';
import { createRecord, deleteRecord, getRecord, type Viewer } from '../records.js';
import { innKey } from '../integrations/onec-matching.js';
import { propagateContractLinks } from '../integrations/onec-documents.js';
import { requireCase, workflowError } from './model.js';

export { linkState } from './onec-contracts.js';

/**
 * Ручная привязка договора 1С к сделке или договору ERP, «Отвязать» и
 * «Создать договор ERP из договора 1С». Решение человека пишется в
 * manual_* (0132) и сразу становится действующей привязкой (record_id);
 * синхронизация его не трогает. Права — как у правки карточки в окне сделки
 * (requireCase): право правки типа, и не наблюдатель этой записи.
 */
interface OnecContractRow {
  id: number; source_key: string; external_id: string; number: string; issued_at: string | null;
  amount: string | null; record_id: number | null; live_record_id: number | null; counterparty_id: number | null; inn: string | null;
  manual_linked_at: string | null;
}
export interface ClientSide { counterpartyId: number | null; inn: string | null }

/** Тот же клиент: тот же контрагент ERP, а если у ИНН в ERP дубли (контрагент не выбран) — тот же ИНН. */
export function sameClient(target: ClientSide, doc: ClientSide): boolean {
  if (target.counterpartyId == null) return false;
  if (doc.counterpartyId != null) return doc.counterpartyId === target.counterpartyId;
  const inn = innKey(doc.inn);
  return inn != null && innKey(target.inn) === inn;
}

/** «Договор № В-42 от 25.02.2019» — дата всегда с годом. */
export function onecContractTitle(number: string, issuedAt: string | null): string {
  if (!number.trim()) return 'Договор из 1С';
  const date = issuedAt && /^\d{4}-\d{2}-\d{2}$/.test(issuedAt) ? ` от ${issuedAt.slice(8, 10)}.${issuedAt.slice(5, 7)}.${issuedAt.slice(0, 4)}` : '';
  return `Договор № ${number.trim()}${date}`;
}

/** Карточка договора ERP по договору 1С. Суммы нет — поля нет: ноль утверждал бы бесплатный договор. */
export function contractFromOnec(doc: { number: string; issued_at: string | null; amount: string | null }, counterpartyId: number | null,
  actorId: number): RecordCreate {
  const amount = doc.amount == null ? null : Number(doc.amount);
  const data = { ...(doc.number.trim() ? { number: doc.number.trim() } : {}), ...(amount != null && Number.isFinite(amount) ? { amount } : {}) };
  return { objectTypeKey: 'contract', title: onecContractTitle(doc.number, doc.issued_at), counterpartyId, data, assigneeIds: [actorId] };
}

async function contractDoc(id: number): Promise<OnecContractRow> {
  const row = (await pool.query<OnecContractRow>(`SELECT d.id,d.source_key,d.external_id,d.number,to_char(d.issued_at,'YYYY-MM-DD') AS issued_at,
      d.amount,d.record_id,r.id AS live_record_id,d.counterparty_id,d.payload->>'counterpartyInn' AS inn,d.manual_linked_at
    FROM document_workflow_external_documents d
    LEFT JOIN records r ON r.id=d.record_id AND r.account_id=d.account_id AND r.deleted_at IS NULL
    WHERE d.id=$1 AND d.provider='onec' AND d.kind='contract'`, [id])).rows[0];
  if (!row) workflowError('Договор 1С не найден', 404);
  return { ...row, record_id: row.record_id == null ? null : Number(row.record_id),
    live_record_id: row.live_record_id == null ? null : Number(row.live_record_id),
    counterparty_id: row.counterparty_id == null ? null : Number(row.counterparty_id) };
}

async function partyInn(counterpartyId: number | null): Promise<string | null> {
  if (counterpartyId == null) return null;
  return (await pool.query(`SELECT data->>'inn' AS inn FROM records WHERE id=$1 AND deleted_at IS NULL`, [counterpartyId])).rows[0]?.inn ?? null;
}

/** Документы 1С без клиента в ERP видит только администратор (вкладка «Счета», «Завести клиентов из 1С»). */
export function seesUnmatchedOnec(role: Viewer['role']): boolean {
  return role === 'owner' || role === 'admin';
}

/**
 * Договор 1С клиента, которого зритель не видит, не раскрывается ни номером,
 * ни суммой: по чужому id нельзя ни завести карточку, ни привязать, ни отвязать.
 *
 * Было (аудит 16.10.2026, M5): при пустом counterparty_id проверка пропускала
 * любого — участник по перебору id заводил карточку по любому из ~1705
 * договоров 1С без клиента в ERP и видел его номер, сумму, счета и оплаты.
 * Стало: такой договор — только администратору. Исключение — договор уже
 * привязан к карточке, которую зритель видит: окно этой карточки и так его
 * показывает, а отвязать без права правки не даст requireCurrentEdit.
 */
async function requireVisibleClient(doc: OnecContractRow, viewer: Viewer): Promise<void> {
  if (doc.counterparty_id != null) {
    if (!(await getRecord(doc.counterparty_id, viewer))) workflowError('Договор 1С не найден', 404);
    return;
  }
  if (seesUnmatchedOnec(viewer.role)) return;
  if (doc.live_record_id != null && await getRecord(doc.live_record_id, viewer)) return;
  workflowError('Договор 1С не найден', 404);
}

/**
 * Сменить действующую привязку вправе тот, кто вправе править карточку, к
 * которой договор привязан сейчас: иначе деньги чужой сделки можно было бы
 * увести в свою. Карточки больше нет (удалена) — хватает права правки договоров.
 */
async function requireCurrentEdit(doc: OnecContractRow, viewer: Viewer): Promise<void> {
  if (doc.live_record_id != null) await requireCase(doc.live_record_id, viewer, true);
  else if (!(await can('contract', viewer.role, 'edit'))) workflowError('Редактирование договоров вам запрещено', 403);
}

/**
 * Решение человека и действующая привязка — одной записью; счета и оплаты
 * договора следуют за ней сразу. onlyUnbound — договор не должен успеть
 * привязаться к живой карточке, пока заводили новую (ссылка на удалённую в
 * Корзину карточку заменяется атомарно): иначе вернём false.
 */
async function setManualLink(doc: OnecContractRow, recordId: number | null, userId: number, onlyUnbound = false): Promise<boolean> {
  const unboundFilter = onlyUnbound
    ? ` AND (record_id IS NULL OR NOT EXISTS (
        SELECT 1 FROM records r
        WHERE r.id=document_workflow_external_documents.record_id
          AND r.account_id=document_workflow_external_documents.account_id
          AND r.deleted_at IS NULL
      ))`
    : '';
  return tx(async db => {
    const updated = await db.query(`UPDATE document_workflow_external_documents
      SET manual_record_id=$2,manual_linked_by=$3,manual_linked_at=now(),record_id=$2
      WHERE id=$1${unboundFilter} RETURNING account_id`, [doc.id, recordId, userId]);
    const acc = Number(updated.rows[0]?.account_id);
    if (!acc) return false;
    await propagateContractLinks(db, acc, doc.source_key, [doc.external_id]);
    return true;
  });
}

const LINK_CONFLICT = 'Привязка договора 1С успела измениться. Обновите страницу и повторите действие.';

function sameInstant(a: unknown, b: unknown): boolean {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  const ta = a instanceof Date ? a.getTime() : Date.parse(String(a));
  const tb = b instanceof Date ? b.getTime() : Date.parse(String(b));
  return Number.isFinite(ta) && Number.isFinite(tb) ? ta === tb : String(a) === String(b);
}

/**
 * Атомарная смена ручной привязки с проверкой, что текущее состояние договора 1С
 * и целевой карточки не изменились между проверкой прав и обновлением (защита от
 * гонки TOCTOU, #717): строка договора блокируется FOR UPDATE OF d, сверяются
 * record_id, существование неудалённой привязанной карточки, counterparty_id, ИНН
 * и manual_linked_at; при привязке дополнительно проверяется, что целевая карточка
 * не удалена и её контрагент не сменился.
 */
async function setManualLinkChecked(
  doc: OnecContractRow,
  recordId: number | null,
  userId: number,
  expectedTargetCounterpartyId?: number | null,
): Promise<'ok' | 'not_found' | 'conflict'> {
  const expectedLive = doc.live_record_id != null;
  return tx(async db => {
    const locked = (await db.query<{
      account_id: string | number;
      record_id: string | number | null;
      has_live_record: boolean;
      counterparty_id: string | number | null;
      inn: string | null;
      manual_linked_at: string | Date | null;
    }>(
      `SELECT d.account_id, d.record_id, d.counterparty_id,
              d.payload->>'counterpartyInn' AS inn, d.manual_linked_at,
              EXISTS (
                SELECT 1 FROM records r
                 WHERE r.id=d.record_id
                   AND r.account_id=d.account_id
                   AND r.deleted_at IS NULL
              ) AS has_live_record
         FROM document_workflow_external_documents d
        WHERE d.id=$1 AND d.provider='onec' AND d.kind='contract'
          FOR UPDATE OF d`,
      [doc.id],
    )).rows[0];
    if (!locked) return 'not_found';
    const actualRecordId = locked.record_id == null ? null : Number(locked.record_id);
    const actualCounterpartyId = locked.counterparty_id == null ? null : Number(locked.counterparty_id);
    if (
      actualRecordId !== doc.record_id
      || locked.has_live_record !== expectedLive
      || actualCounterpartyId !== doc.counterparty_id
      || (locked.inn ?? null) !== doc.inn
      || !sameInstant(locked.manual_linked_at, doc.manual_linked_at)
    ) {
      return 'conflict';
    }
    const acc = Number(locked.account_id);
    if (recordId != null) {
      const targetRow = (await db.query<{ counterparty_id: string | number | null }>(
        `SELECT counterparty_id FROM records WHERE id=$1 AND account_id=$2 AND deleted_at IS NULL`,
        [recordId, acc],
      )).rows[0];
      if (!targetRow) return 'conflict';
      const actualTargetParty = targetRow.counterparty_id == null ? null : Number(targetRow.counterparty_id);
      if (expectedTargetCounterpartyId !== undefined && actualTargetParty !== expectedTargetCounterpartyId) {
        return 'conflict';
      }
    }
    await db.query(
      `UPDATE document_workflow_external_documents
          SET manual_record_id=$2,manual_linked_by=$3,manual_linked_at=now(),record_id=$2
        WHERE id=$1 AND account_id=$4 AND provider='onec' AND kind='contract'`,
      [doc.id, recordId, userId, acc],
    );
    await propagateContractLinks(db, acc, doc.source_key, [doc.external_id]);
    return 'ok';
  });
}

export async function linkOnecContract(docId: number, recordId: number, viewer: Viewer): Promise<{ recordId: number }> {
  const target = await requireCase(recordId, viewer, true);
  const doc = await contractDoc(docId);
  await requireVisibleClient(doc, viewer);
  if (doc.record_id !== recordId) await requireCurrentEdit(doc, viewer);
  const counterpartyId = target.counterpartyId == null ? null : Number(target.counterpartyId);
  const client = { counterpartyId, inn: await partyInn(counterpartyId) };
  if (!sameClient(client, { counterpartyId: doc.counterparty_id, inn: doc.inn })) {
    workflowError(counterpartyId == null
      ? 'У карточки не выбран клиент. Укажите контрагента, затем привяжите договор 1С.'
      : 'Договор 1С другого клиента: привязать можно только к сделке или договору того же контрагента.');
  }
  const outcome = await setManualLinkChecked(doc, recordId, viewer.userId, counterpartyId);
  if (outcome === 'not_found') workflowError('Договор 1С не найден', 404);
  if (outcome === 'conflict') workflowError(LINK_CONFLICT, 409);
  return { recordId };
}

/** Отвязать вправе тот, кто вправе править карточку, к которой договор привязан сейчас. */
export async function unlinkOnecContract(docId: number, viewer: Viewer): Promise<void> {
  const doc = await contractDoc(docId);
  await requireVisibleClient(doc, viewer);
  // Отвязывать нечего: ставить «отвязано вручную» значило бы молча выключить автосопоставление.
  if (doc.record_id == null && doc.manual_linked_at == null) workflowError('Договор 1С и так не привязан ни к одной карточке', 409);
  await requireCurrentEdit(doc, viewer);
  const outcome = await setManualLinkChecked(doc, null, viewer.userId);
  if (outcome === 'not_found') workflowError('Договор 1С не найден', 404);
  if (outcome === 'conflict') workflowError(LINK_CONFLICT, 409);
}

/**
 * Убрать в Корзину карточку, которую только что завёл этот же человек. Права
 * удаления у сотрудника по умолчанию нет, но свою лишнюю карточку, созданную
 * мгновение назад этим же действием, оставлять сиротой хуже.
 */
async function discardCreated(recordId: number, viewer: Viewer): Promise<void> {
  try {
    await deleteRecord(recordId, viewer);
  } catch {
    await pool.query('UPDATE records SET deleted_at=now() WHERE id=$1 AND author_id=$2 AND deleted_at IS NULL', [recordId, viewer.userId]);
  }
}

const ALREADY_BOUND ='Договор 1С уже привязан к карточке ERP. Чтобы завести новую, сначала отвяжите его.';
/** Договоры 1С, по которым карточка уже заводится: второй клик не заводит вторую. */
const creating = new Set<number>();

/**
 * Договор ERP из договора 1С: номер, дата, сумма и клиент — если он найден по
 * ИНН однозначно (counterparty_id договору 1С ставит только единственная
 * карточка с этим ИНН). Сразу привязан вручную.
 */
export async function createContractFromOnec(docId: number, viewer: Viewer): Promise<{ recordId: number }> {
  if (!(await can('contract', viewer.role, 'create'))) workflowError('Заводить договоры вам запрещено', 403);
  if (creating.has(docId)) workflowError('Договор по нему уже заводится', 409);
  creating.add(docId);
  try {
    const doc = await contractDoc(docId);
    await requireVisibleClient(doc, viewer);
    if (doc.live_record_id != null) workflowError(ALREADY_BOUND, 409);
    const recordId = Number((await createRecord(contractFromOnec(doc, doc.counterparty_id, viewer.userId), viewer.userId)).id);
    // Пока заводили карточку, договор 1С привязали (другая вкладка, синхронизация) —
    // новая карточка лишняя: убираем её в Корзину, а не оставляем сиротой.
    if (!(await setManualLink(doc, recordId, viewer.userId, true))) {
      await discardCreated(recordId, viewer);
      workflowError(ALREADY_BOUND, 409);
    }
    return { recordId };
  } finally {
    creating.delete(docId);
  }
}
