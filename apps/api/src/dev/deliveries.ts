// Поставки релиза заказчику и обещания по внешним проектам (GitLab #418, #449):
// версия у заказчика, отставание от последнего релиза продукта, состав/чек-лист/инструкция,
// автозаполнение из релиза, расчёт риска срыва обещаний и сводка для карточки CRM.
import { pool, tx, type Db } from '../db.js';
import { accountId } from '../metamodel.js';
import { runWithActorPermissions } from '../permission-context.js';
import { can } from '../permissions.js';
import { NOT_DUPLICATE_SQL, RECORD_OPEN_SQL } from '../record-open.js';
import { assertMayChangeTask, getRecord, recordReadScopeSql, type Viewer } from '../records.js';
import { displayNameSql } from '../user-name.js';
import { httpError } from './intake-common.js';
import { compositionOf, releaseHeads, type ReleaseHead } from './product-releases.js';
import { productsOfProjects } from './products.js';
import { assertProjectAccess, readScopeForRecords } from './project-access.js';
import { projectKeysOfRecords, taskKeyFormatter } from './project-key.js';
import { visibleCounterpartyTitles, visibleProjectTitles } from './visible-projects.js';

export const DELIVERY_STATUSES = ['planned', 'delivered', 'rolled_back'] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

export const DELIVERY_CHECKLIST_PHASES = ['install', 'upgrade', 'rollback'] as const;
export type DeliveryChecklistPhase = (typeof DELIVERY_CHECKLIST_PHASES)[number];

export const DELIVERY_COMPOSITION_KINDS = ['feature', 'fix', 'change', 'other'] as const;
export type DeliveryCompositionKind = (typeof DELIVERY_COMPOSITION_KINDS)[number];

export const PROMISE_STATUSES = ['open', 'delivered', 'at_risk', 'missed'] as const;
export type PromiseStatus = (typeof PROMISE_STATUSES)[number];

export const MAX_VERSION_LABEL_LEN = 120;
export const MAX_ENVIRONMENT_LEN = 60;
export const MAX_INSTRUCTIONS_LEN = 20000;
export const MAX_KNOWN_ISSUES_LEN = 10000;
export const MAX_PROMISE_TITLE_LEN = 300;
export const MAX_PROMISE_NOTES_LEN = 4000;
export const MAX_CHECKLIST_ITEMS = 100;
export const MAX_COMPOSITION_ITEMS = 200;

export interface DeliveryCompositionItem {
  recordId: number | null;
  key: string | null;
  title: string;
  kind: DeliveryCompositionKind;
}

export interface DeliveryChecklistItem {
  id: string;
  text: string;
  done: boolean;
  phase: DeliveryChecklistPhase;
}

export interface DeliveryReleaseRef {
  id: number;
  boardId: number;
  name: string;
  version: string | null;
  endsOn: string | null;
  closedAt: string | null;
}

export interface CustomerDeliveryItem {
  id: number;
  projectId: number;
  projectName: string;
  customerRecordId: number | null;
  customerName: string | null;
  contractRecordId: number | null;
  contractTitle: string | null;
  releaseId: number | null;
  release: DeliveryReleaseRef | null;
  /** Связь с релизом есть в БД, но сам релиз архивирован или скрыт правами. */
  releaseHidden?: boolean;
  versionLabel: string;
  environment: string;
  deliveredAt: string | null;
  status: DeliveryStatus;
  composition: DeliveryCompositionItem[];
  checklist: DeliveryChecklistItem[];
  checklistDone: number;
  checklistTotal: number;
  instructions: string;
  knownIssues: string;
  versionsBehind: number;
  latestProductVersion: string | null;
  createdBy: number | null;
  createdByName: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DeliveriesListResult {
  items: CustomerDeliveryItem[];
  latestProductVersion: string | null;
  currentInstalled: CustomerDeliveryItem | null;
  canManage: boolean;
}

export interface ReleaseDeliveryPrefill {
  releaseId: number;
  releaseName: string;
  versionLabel: string;
  composition: DeliveryCompositionItem[];
  knownIssues: string;
  defaultChecklist: DeliveryChecklistItem[];
}

export interface CustomerPromiseItem {
  id: number;
  projectId: number;
  projectName: string;
  customerRecordId: number | null;
  customerName: string | null;
  contractRecordId: number | null;
  contractTitle: string | null;
  releaseId: number | null;
  release: DeliveryReleaseRef | null;
  /** Связь с релизом есть в БД, но сам релиз архивирован или скрыт правами. */
  releaseHidden?: boolean;
  title: string;
  promisedDate: string | null;
  status: PromiseStatus;
  effectiveStatus: PromiseStatus;
  atRisk: boolean;
  missed: boolean;
  slipReason: string | null;
  daysToDue: number | null;
  notes: string;
  createdBy: number | null;
  createdByName: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PromisesCounts {
  all: number;
  open: number;
  atRisk: number;
  missed: number;
  delivered: number;
}

export interface PromisesListResult {
  items: CustomerPromiseItem[];
  counts: PromisesCounts;
  canManage: boolean;
}

export interface CustomerDeliverySummary {
  recordId: number;
  recordType: 'counterparty' | 'contact' | 'contract';
  customerName: string;
  installedVersions: CustomerDeliveryItem[];
  deliveries: CustomerDeliveryItem[];
  promises: CustomerPromiseItem[];
  stats: {
    totalDeliveries: number;
    maxVersionsBehind: number;
    openPromises: number;
    atRiskPromises: number;
    missedPromises: number;
  };
}

export interface CreateDeliveryInput {
  projectId: number;
  customerRecordId?: number | null;
  contractRecordId?: number | null;
  releaseId?: number | null;
  versionLabel?: string;
  environment?: string;
  deliveredAt?: string | null;
  status?: DeliveryStatus;
  composition?: readonly Partial<DeliveryCompositionItem>[];
  checklist?: readonly Partial<DeliveryChecklistItem>[];
  instructions?: string;
  knownIssues?: string;
  autoFillFromRelease?: boolean;
}

export interface UpdateDeliveryInput {
  customerRecordId?: number | null;
  contractRecordId?: number | null;
  releaseId?: number | null;
  versionLabel?: string;
  environment?: string;
  deliveredAt?: string | null;
  status?: DeliveryStatus;
  composition?: readonly Partial<DeliveryCompositionItem>[];
  checklist?: readonly Partial<DeliveryChecklistItem>[];
  instructions?: string;
  knownIssues?: string;
}

export interface CreatePromiseInput {
  projectId: number;
  customerRecordId?: number | null;
  contractRecordId?: number | null;
  releaseId?: number | null;
  title: string;
  promisedDate?: string | null;
  status?: PromiseStatus;
  notes?: string;
}

export interface UpdatePromiseInput {
  customerRecordId?: number | null;
  contractRecordId?: number | null;
  releaseId?: number | null;
  title?: string;
  promisedDate?: string | null;
  status?: PromiseStatus;
  notes?: string;
}

export interface ReleasedVersionInfo {
  id: number;
  version: string | null;
  name: string;
  releasedAt: string;
}

export const DEFAULT_DELIVERY_CHECKLIST: readonly DeliveryChecklistItem[] = [
  { id: 'chk-backup', text: 'Снять резервную копию БД и конфигурации перед обновлением', done: false, phase: 'upgrade' },
  { id: 'chk-migrations', text: 'Применить миграции БД и проверить целостность схемы', done: false, phase: 'install' },
  { id: 'chk-smoke', text: 'Выполнить дымовую проверку ключевых сценариев у заказчика', done: false, phase: 'install' },
  { id: 'chk-rollback', text: 'Подготовить план и артефакты отката на предыдущую версию', done: false, phase: 'rollback' },
];

function assertStaff(viewer: Viewer): void {
  if (viewer.isStaff === false) throw httpError(403, 'Раздел поставок доступен только сотрудникам');
}

function toIso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
}

function toDateOnly(v: Date | string | null | undefined): string | null {
  if (v == null) return null;
  if (typeof v === 'string') {
    const trimmed = v.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
    const d = new Date(trimmed);
    return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
  }
  return v.toISOString().slice(0, 10);
}

export function normalizeChecklist(raw: unknown): DeliveryChecklistItem[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: DeliveryChecklistItem[] = [];
  for (let i = 0; i < raw.length && out.length < MAX_CHECKLIST_ITEMS; i += 1) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const text = typeof obj.text === 'string' ? obj.text.trim().slice(0, 500) : '';
    if (!text) continue;
    const rawPhase = typeof obj.phase === 'string' ? obj.phase : 'install';
    const phase: DeliveryChecklistPhase = (DELIVERY_CHECKLIST_PHASES as readonly string[]).includes(rawPhase)
      ? rawPhase as DeliveryChecklistPhase
      : 'install';
    const rawId = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim().slice(0, 64) : `item-${out.length + 1}`;
    let id = rawId;
    let suffix = 2;
    while (seen.has(id)) {
      id = `${rawId}-${suffix}`;
      suffix += 1;
    }
    seen.add(id);
    out.push({ id, text, done: obj.done === true, phase });
  }
  return out;
}

export function normalizeComposition(raw: unknown): DeliveryCompositionItem[] {
  if (!Array.isArray(raw)) return [];
  const out: DeliveryCompositionItem[] = [];
  for (let i = 0; i < raw.length && out.length < MAX_COMPOSITION_ITEMS; i += 1) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const title = typeof obj.title === 'string' ? obj.title.trim().slice(0, 300) : '';
    if (!title) continue;
    const recIdNum = obj.recordId == null ? null : Number(obj.recordId);
    const recordId = recIdNum != null && Number.isSafeInteger(recIdNum) && recIdNum > 0 ? recIdNum : null;
    const key = typeof obj.key === 'string' && obj.key.trim() ? obj.key.trim().slice(0, 40) : null;
    const rawKind = typeof obj.kind === 'string' ? obj.kind : 'feature';
    const kind: DeliveryCompositionKind = (DELIVERY_COMPOSITION_KINDS as readonly string[]).includes(rawKind)
      ? rawKind as DeliveryCompositionKind
      : 'feature';
    out.push({ recordId, key, title, kind });
  }
  return out;
}

function normalizeVersionTag(value: string | null | undefined): string {
  return (value ?? '').trim().toLowerCase().replace(/^[vв]\s*/i, '');
}

/**
 * Вычисляет, на сколько выпущенных релизов продукта отстаёт поставка у заказчика.
 * releasedVersions отсортирован по возрастанию даты выпуска (от старых к новому).
 */
export function computeVersionsBehind(
  delivery: { releaseId: number | null; versionLabel: string; deliveredAt: string | null },
  releasedVersions: readonly ReleasedVersionInfo[],
): { versionsBehind: number; latestProductVersion: string | null } {
  if (!releasedVersions.length) {
    return { versionsBehind: 0, latestProductVersion: null };
  }
  const latest = releasedVersions[releasedVersions.length - 1]!;
  const latestProductVersion = latest.version || latest.name;

  if (delivery.releaseId != null) {
    const idx = releasedVersions.findIndex((r) => r.id === delivery.releaseId);
    if (idx >= 0) {
      return { versionsBehind: Math.max(0, releasedVersions.length - 1 - idx), latestProductVersion };
    }
  }

  const normLabel = normalizeVersionTag(delivery.versionLabel);
  if (normLabel) {
    for (let i = releasedVersions.length - 1; i >= 0; i -= 1) {
      const r = releasedVersions[i]!;
      if (
        (r.version && normalizeVersionTag(r.version) === normLabel)
        || normalizeVersionTag(r.name) === normLabel
      ) {
        return { versionsBehind: Math.max(0, releasedVersions.length - 1 - i), latestProductVersion };
      }
    }
  }

  if (delivery.deliveredAt) {
    const deliveredMs = Date.parse(delivery.deliveredAt);
    if (Number.isFinite(deliveredMs)) {
      const newer = releasedVersions.filter((r) => Date.parse(r.releasedAt) > deliveredMs).length;
      return { versionsBehind: newer, latestProductVersion };
    }
  }

  return { versionsBehind: 0, latestProductVersion };
}

/**
 * Расчёт фактического статуса и риска срыва обещания заказчику:
 * если дата обещания прошла — «missed»; если срок открытого релиза уехал позже обещанной даты — «at_risk».
 */
export function computePromiseRisk(
  input: {
    status: PromiseStatus;
    promisedDate: string | null;
    releaseEndsOn: string | null;
    releaseClosedAt: string | null;
  },
  todayIso: string = new Date().toISOString().slice(0, 10),
): {
  effectiveStatus: PromiseStatus;
  atRisk: boolean;
  missed: boolean;
  slipReason: string | null;
  daysToDue: number | null;
} {
  const daysToDue = input.promisedDate
    ? Math.round((Date.parse(`${input.promisedDate}T00:00:00Z`) - Date.parse(`${todayIso}T00:00:00Z`)) / 86_400_000)
    : null;

  if (input.status === 'delivered') {
    return { effectiveStatus: 'delivered', atRisk: false, missed: false, slipReason: null, daysToDue };
  }
  if (input.status === 'missed') {
    return {
      effectiveStatus: 'missed',
      atRisk: false,
      missed: true,
      slipReason: input.promisedDate ? `Срок обещания (${input.promisedDate}) сорван` : 'Обещание отмечено как сорванное',
      daysToDue,
    };
  }
  if (input.promisedDate && input.promisedDate < todayIso) {
    return {
      effectiveStatus: 'missed',
      atRisk: true,
      missed: true,
      slipReason: `Срок обещания прошёл (${input.promisedDate})`,
      daysToDue,
    };
  }
  if (!input.releaseClosedAt && input.releaseEndsOn && input.promisedDate && input.releaseEndsOn > input.promisedDate) {
    return {
      effectiveStatus: 'at_risk',
      atRisk: true,
      missed: false,
      slipReason: `Срок релиза (${input.releaseEndsOn}) позже обещанной даты (${input.promisedDate})`,
      daysToDue,
    };
  }
  if (input.status === 'at_risk') {
    return {
      effectiveStatus: 'at_risk',
      atRisk: true,
      missed: false,
      slipReason: 'Отмечено как под риском',
      daysToDue,
    };
  }
  return { effectiveStatus: 'open', atRisk: false, missed: false, slipReason: null, daysToDue };
}

function inferCompositionKind(title: string, resolution: string | null): DeliveryCompositionKind {
  if (resolution === 'fixed') return 'fix';
  if (/^(fix|bug|hotfix|исправ|фикс|ошибк|баг)/i.test(title.trim())) return 'fix';
  return 'feature';
}

interface RawDeliveryRow {
  id: string;
  projectId: string;
  customerRecordId: string | null;
  contractRecordId: string | null;
  releaseId: string | null;
  versionLabel: string;
  environment: string;
  deliveredAt: Date | string | null;
  status: DeliveryStatus;
  composition: unknown;
  checklist: unknown;
  instructions: string;
  knownIssues: string;
  createdBy: string | null;
  createdByName: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

interface RawPromiseRow {
  id: string;
  projectId: string;
  customerRecordId: string | null;
  contractRecordId: string | null;
  releaseId: string | null;
  title: string;
  promisedDate: Date | string | null;
  status: PromiseStatus;
  notes: string;
  createdBy: string | null;
  createdByName: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

const SELECT_DELIVERY_SQL = `
  SELECT d.id,
         d.project_id AS "projectId",
         d.customer_record_id AS "customerRecordId",
         d.contract_record_id AS "contractRecordId",
         d.release_id AS "releaseId",
         d.version_label AS "versionLabel",
         d.environment,
         d.delivered_at AS "deliveredAt",
         d.status,
         d.composition,
         d.checklist,
         d.instructions,
         d.known_issues AS "knownIssues",
         d.created_by AS "createdBy",
         ${displayNameSql('u')} AS "createdByName",
         d.created_at AS "createdAt",
         d.updated_at AS "updatedAt"
    FROM dev_customer_deliveries d
    LEFT JOIN users u ON u.id = d.created_by AND u.account_id = d.account_id
`;

const SELECT_PROMISE_SQL = `
  SELECT p.id,
         p.project_id AS "projectId",
         p.customer_record_id AS "customerRecordId",
         p.contract_record_id AS "contractRecordId",
         p.release_id AS "releaseId",
         p.title,
         to_char(p.promised_date, 'YYYY-MM-DD') AS "promisedDate",
         p.status,
         p.notes,
         p.created_by AS "createdBy",
         ${displayNameSql('u')} AS "createdByName",
         p.created_at AS "createdAt",
         p.updated_at AS "updatedAt"
    FROM dev_customer_promises p
    LEFT JOIN users u ON u.id = p.created_by AND u.account_id = p.account_id
`;

async function visibleContractTitles(
  acc: number,
  viewer: Viewer,
  ids: Iterable<number | null | undefined>,
): Promise<Map<number, string>> {
  const wanted = [...new Set(ids)].filter((id): id is number => id != null);
  if (!wanted.length) return new Map();
  const params: unknown[] = [acc, wanted];
  const scope = recordReadScopeSql(viewer, params, await readScopeForRecords(viewer, wanted));
  const { rows } = await pool.query<{ id: string; title: string }>(
    `SELECT r.id, r.title
       FROM records r
       JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'contract'
      WHERE r.account_id = $1 AND r.id = ANY($2::bigint[]) AND r.deleted_at IS NULL ${scope}`,
    params,
  );
  return new Map(rows.map((r) => [Number(r.id), r.title]));
}

async function releasedVersionsByProject(
  acc: number,
  projectIds: readonly number[],
): Promise<Map<number, ReleasedVersionInfo[]>> {
  const unique = [...new Set(projectIds)];
  const out = new Map<number, ReleasedVersionInfo[]>();
  if (!unique.length) return out;

  const productByProject = await productsOfProjects(unique);
  const ownerIds = [...new Set(unique.map((pid) => productByProject.get(pid) ?? pid))];
  const { rows } = await pool.query<{
    id: string;
    productId: string;
    version: string | null;
    name: string;
    releasedAt: Date | string;
  }>(
    `SELECT rel.id, b.project_id AS "productId", rel.version, b.name, rel.released_at AS "releasedAt"
       FROM dev_releases rel
       JOIN boards b ON b.id = rel.board_id AND b.account_id = rel.account_id
      WHERE rel.account_id = $1
        AND b.project_id = ANY($2::bigint[])
        AND b.archived_at IS NULL
        AND rel.released_at IS NOT NULL
      ORDER BY rel.released_at ASC, rel.id ASC`,
    [acc, ownerIds],
  );

  const byProduct = new Map<number, ReleasedVersionInfo[]>();
  for (const r of rows) {
    const pid = Number(r.productId);
    const list = byProduct.get(pid) ?? [];
    list.push({
      id: Number(r.id),
      version: r.version,
      name: r.name,
      releasedAt: toIso(r.releasedAt),
    });
    byProduct.set(pid, list);
  }
  for (const pid of unique) {
    const owner = productByProject.get(pid) ?? pid;
    out.set(pid, byProduct.get(owner) ?? []);
  }
  return out;
}

async function computeCanManage(viewer: Viewer, projectId?: number): Promise<boolean> {
  const [canCreate, canEdit] = await Promise.all([
    can('task', viewer.role, 'create'),
    can('task', viewer.role, 'edit'),
  ]);
  if (!canCreate || !canEdit) return false;
  if (projectId == null) return true;
  return assertMayChangeTask(projectId, viewer.userId).then(() => true, () => false);
}

async function projectDefaultCounterparty(acc: number, projectId: number, db: Db = pool): Promise<number | null> {
  const { rows } = await db.query<{ counterparty_id: string | null }>(
    `SELECT counterparty_id FROM records WHERE id = $1 AND account_id = $2 AND deleted_at IS NULL`,
    [projectId, acc],
  );
  return rows[0]?.counterparty_id != null ? Number(rows[0].counterparty_id) : null;
}

async function assertOptionalCustomerVisible(viewer: Viewer, customerRecordId: number | null | undefined): Promise<void> {
  if (customerRecordId == null) return;
  const visible = await visibleCounterpartyTitles(viewer, [customerRecordId]);
  if (!visible.has(customerRecordId)) throw httpError(404, 'Контрагент не найден или недоступен');
}

async function assertOptionalContractVisible(acc: number, viewer: Viewer, contractRecordId: number | null | undefined): Promise<void> {
  if (contractRecordId == null) return;
  const visible = await visibleContractTitles(acc, viewer, [contractRecordId]);
  if (!visible.has(contractRecordId)) throw httpError(404, 'Договор не найден или недоступен');
}

async function assertOptionalReleaseVisible(viewer: Viewer, releaseId: number | null | undefined): Promise<ReleaseHead | null> {
  if (releaseId == null) return null;
  const head = (await releaseHeads(viewer, { releaseIds: [releaseId] }))[0];
  if (!head) throw httpError(404, 'Релиз не найден');
  return head;
}

/**
 * Вычислить итоговый release_id при PATCH поставки или обещания (#780):
 * - если поле не передано (undefined) — сохраняем прежнюю связь;
 * - если передано null, но прежний релиз архивирован или скрыт от редактора —
 *   сохраняем прежний release_id, чтобы редактирование других полей не стирало историю;
 * - если прежний релиз виден и передано null — отвязываем;
 * - если передан новый видимый releaseId — переключаем на него.
 */
async function resolveNextReleaseId(
  existingReleaseId: number | null,
  inputReleaseId: number | null | undefined,
  viewer: Viewer,
): Promise<number | null> {
  if (inputReleaseId === undefined) return existingReleaseId;
  if (inputReleaseId === null && existingReleaseId != null) {
    const visibleExisting = (await releaseHeads(viewer, { releaseIds: [existingReleaseId] }))[0];
    return visibleExisting ? null : existingReleaseId;
  }
  return inputReleaseId;
}

function toReleaseRef(h: ReleaseHead): DeliveryReleaseRef {
  return {
    id: h.id,
    boardId: h.boardId,
    name: h.name,
    version: h.version,
    endsOn: h.endsOn,
    closedAt: h.closedAt,
  };
}

async function enrichDeliveries(
  acc: number,
  viewer: Viewer,
  rows: readonly RawDeliveryRow[],
): Promise<CustomerDeliveryItem[]> {
  if (!rows.length) return [];
  const projectIds = [...new Set(rows.map((r) => Number(r.projectId)))];
  const customerIds = [...new Set(rows.flatMap((r) => (r.customerRecordId ? [Number(r.customerRecordId)] : [])))];
  const contractIds = [...new Set(rows.flatMap((r) => (r.contractRecordId ? [Number(r.contractRecordId)] : [])))];
  const releaseIds = [...new Set(rows.flatMap((r) => (r.releaseId ? [Number(r.releaseId)] : [])))];

  const [projectTitles, customerTitles, contractTitles, releases, releasedByProj] = await Promise.all([
    visibleProjectTitles(viewer, projectIds),
    visibleCounterpartyTitles(viewer, customerIds),
    visibleContractTitles(acc, viewer, contractIds),
    releaseIds.length ? releaseHeads(viewer, { releaseIds }) : Promise.resolve([]),
    releasedVersionsByProject(acc, projectIds),
  ]);

  const releaseMap = new Map(releases.map((h) => [h.id, toReleaseRef(h)]));

  return rows.map((r) => {
    const pid = Number(r.projectId);
    const custId = r.customerRecordId != null ? Number(r.customerRecordId) : null;
    const contractId = r.contractRecordId != null ? Number(r.contractRecordId) : null;
    const relId = r.releaseId != null ? Number(r.releaseId) : null;
    const release = relId != null ? releaseMap.get(relId) ?? null : null;
    const deliveredAt = r.deliveredAt != null ? toIso(r.deliveredAt) : null;
    const checklist = normalizeChecklist(r.checklist);
    const composition = normalizeComposition(r.composition);
    const lag = computeVersionsBehind(
      { releaseId: release?.id ?? relId, versionLabel: r.versionLabel, deliveredAt },
      releasedByProj.get(pid) ?? [],
    );

    return {
      id: Number(r.id),
      projectId: pid,
      projectName: projectTitles.get(pid) ?? `#${pid}`,
      customerRecordId: custId != null && customerTitles.has(custId) ? custId : null,
      customerName: custId != null ? customerTitles.get(custId) ?? null : null,
      contractRecordId: contractId != null && contractTitles.has(contractId) ? contractId : null,
      contractTitle: contractId != null ? contractTitles.get(contractId) ?? null : null,
      releaseId: release ? release.id : null,
      release,
      releaseHidden: relId != null && release == null,
      versionLabel: r.versionLabel,
      environment: r.environment,
      deliveredAt,
      status: r.status,
      composition,
      checklist,
      checklistDone: checklist.filter((c) => c.done).length,
      checklistTotal: checklist.length,
      instructions: r.instructions ?? '',
      knownIssues: r.knownIssues ?? '',
      versionsBehind: lag.versionsBehind,
      latestProductVersion: lag.latestProductVersion,
      createdBy: r.createdBy != null ? Number(r.createdBy) : null,
      createdByName: r.createdByName ?? null,
      createdAt: toIso(r.createdAt),
      updatedAt: toIso(r.updatedAt),
    };
  });
}

async function enrichPromises(
  acc: number,
  viewer: Viewer,
  rows: readonly RawPromiseRow[],
  todayIso: string = new Date().toISOString().slice(0, 10),
): Promise<CustomerPromiseItem[]> {
  if (!rows.length) return [];
  const projectIds = [...new Set(rows.map((r) => Number(r.projectId)))];
  const customerIds = [...new Set(rows.flatMap((r) => (r.customerRecordId ? [Number(r.customerRecordId)] : [])))];
  const contractIds = [...new Set(rows.flatMap((r) => (r.contractRecordId ? [Number(r.contractRecordId)] : [])))];
  const releaseIds = [...new Set(rows.flatMap((r) => (r.releaseId ? [Number(r.releaseId)] : [])))];

  const [projectTitles, customerTitles, contractTitles, releases] = await Promise.all([
    visibleProjectTitles(viewer, projectIds),
    visibleCounterpartyTitles(viewer, customerIds),
    visibleContractTitles(acc, viewer, contractIds),
    releaseIds.length ? releaseHeads(viewer, { releaseIds }) : Promise.resolve([]),
  ]);

  const releaseMap = new Map(releases.map((h) => [h.id, toReleaseRef(h)]));

  return rows.map((r) => {
    const pid = Number(r.projectId);
    const custId = r.customerRecordId != null ? Number(r.customerRecordId) : null;
    const contractId = r.contractRecordId != null ? Number(r.contractRecordId) : null;
    const relId = r.releaseId != null ? Number(r.releaseId) : null;
    const release = relId != null ? releaseMap.get(relId) ?? null : null;
    const promisedDate = toDateOnly(r.promisedDate);
    const risk = computePromiseRisk(
      {
        status: r.status,
        promisedDate,
        releaseEndsOn: release?.endsOn ?? null,
        releaseClosedAt: release?.closedAt ?? null,
      },
      todayIso,
    );

    return {
      id: Number(r.id),
      projectId: pid,
      projectName: projectTitles.get(pid) ?? `#${pid}`,
      customerRecordId: custId != null && customerTitles.has(custId) ? custId : null,
      customerName: custId != null ? customerTitles.get(custId) ?? null : null,
      contractRecordId: contractId != null && contractTitles.has(contractId) ? contractId : null,
      contractTitle: contractId != null ? contractTitles.get(contractId) ?? null : null,
      releaseId: release ? release.id : null,
      release,
      releaseHidden: relId != null && release == null,
      title: r.title,
      promisedDate,
      status: r.status,
      effectiveStatus: risk.effectiveStatus,
      atRisk: risk.atRisk,
      missed: risk.missed,
      slipReason: risk.slipReason,
      daysToDue: risk.daysToDue,
      notes: r.notes ?? '',
      createdBy: r.createdBy != null ? Number(r.createdBy) : null,
      createdByName: r.createdByName ?? null,
      createdAt: toIso(r.createdAt),
      updatedAt: toIso(r.updatedAt),
    };
  });
}

/** Автозаполнение состава, известных ограничений и чек-листа поставки из релиза (#449). */
export async function prefillDeliveryFromRelease(
  releaseId: number,
  viewer: Viewer,
): Promise<ReleaseDeliveryPrefill> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    const head = await assertOptionalReleaseVisible(viewer, releaseId);
    if (!head) throw httpError(404, 'Релиз не найден');

    const pairs = await compositionOf([head], acc);
    const recordIds = [...new Set(pairs.map((p) => p.recordId))];
    const composition: DeliveryCompositionItem[] = [];
    const knownLines: string[] = [];

    if (recordIds.length) {
      const params: unknown[] = [acc, recordIds];
      const scope = recordReadScopeSql(viewer, params, await readScopeForRecords(viewer, recordIds));
      const [recRes, keys] = await Promise.all([
        pool.query<{
          id: string;
          title: string;
          statusKey: string | null;
          statusName: string | null;
          isOpen: boolean;
          resolution: string | null;
        }>(
          `SELECT r.id, r.title, s.key AS "statusKey", s.name AS "statusName",
                  ${RECORD_OPEN_SQL} AS "isOpen",
                  NULLIF(btrim(r.data->>'resolution'), '') AS resolution
             FROM records r
             JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
             LEFT JOIN statuses s ON s.id = r.status_id
            WHERE r.account_id = $1 AND r.id = ANY($2::bigint[])
              AND r.deleted_at IS NULL AND ${NOT_DUPLICATE_SQL} ${scope}
            ORDER BY r.id ASC`,
          params,
        ),
        projectKeysOfRecords(recordIds, acc),
      ]);
      const keyOf = taskKeyFormatter(keys);
      for (const rec of recRes.rows) {
        if (rec.statusKey === 'cancelled') continue;
        const id = Number(rec.id);
        const key = keyOf(id);
        if (!rec.isOpen) {
          if (composition.length < MAX_COMPOSITION_ITEMS) {
            composition.push({
              recordId: id,
              key,
              title: rec.title,
              kind: inferCompositionKind(rec.title, rec.resolution),
            });
          }
        } else {
          const st = rec.statusName ? ` (${rec.statusName})` : '';
          knownLines.push(`• ${key} ${rec.title}${st}`);
        }
      }
    }

    return {
      releaseId: head.id,
      releaseName: head.name,
      versionLabel: head.version || head.name,
      composition,
      knownIssues: knownLines.join('\n').slice(0, MAX_KNOWN_ISSUES_LEN),
      defaultChecklist: DEFAULT_DELIVERY_CHECKLIST.map((item) => ({ ...item })),
    };
  });
}

/** Список поставок заказчику с расчётом отставания по версиям (#418, #449). */
export async function listCustomerDeliveries(
  viewer: Viewer,
  opts: {
    projectId?: number;
    customerRecordId?: number;
    contractRecordId?: number;
    releaseId?: number;
    status?: DeliveryStatus;
  } = {},
): Promise<DeliveriesListResult> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    if (opts.projectId != null) await assertProjectAccess(opts.projectId, viewer);
    if (opts.customerRecordId != null) await assertOptionalCustomerVisible(viewer, opts.customerRecordId);
    if (opts.contractRecordId != null) await assertOptionalContractVisible(acc, viewer, opts.contractRecordId);
    if (opts.releaseId != null) await assertOptionalReleaseVisible(viewer, opts.releaseId);

    const where: string[] = ['d.account_id = $1'];
    const params: unknown[] = [acc];
    if (opts.projectId != null) {
      params.push(opts.projectId);
      where.push(`d.project_id = $${params.length}`);
    }
    if (opts.customerRecordId != null) {
      params.push(opts.customerRecordId);
      where.push(`d.customer_record_id = $${params.length}`);
    }
    if (opts.contractRecordId != null) {
      params.push(opts.contractRecordId);
      where.push(`d.contract_record_id = $${params.length}`);
    }
    if (opts.releaseId != null) {
      params.push(opts.releaseId);
      where.push(`d.release_id = $${params.length}`);
    }
    if (opts.status) {
      params.push(opts.status);
      where.push(`d.status = $${params.length}`);
    }

    const [rowsRes, canManage, releasedMap] = await Promise.all([
      pool.query<RawDeliveryRow>(
        `${SELECT_DELIVERY_SQL}
          WHERE ${where.join(' AND ')}
          ORDER BY (d.status = 'planned') DESC, d.delivered_at DESC NULLS FIRST, d.id DESC
          LIMIT 200`,
        params,
      ),
      computeCanManage(viewer, opts.projectId),
      opts.projectId != null
        ? releasedVersionsByProject(acc, [opts.projectId])
        : Promise.resolve(new Map<number, ReleasedVersionInfo[]>()),
    ]);

    let visibleRows = rowsRes.rows;
    if (opts.projectId == null && visibleRows.length) {
      const titles = await visibleProjectTitles(viewer, visibleRows.map((r) => Number(r.projectId)));
      visibleRows = visibleRows.filter((r) => titles.has(Number(r.projectId)));
    }

    const items = await enrichDeliveries(acc, viewer, visibleRows);
    const currentInstalled = items
      .filter((d) => d.status === 'delivered')
      .sort((a, b) => (b.deliveredAt ?? '').localeCompare(a.deliveredAt ?? '') || b.id - a.id)[0] ?? null;
    const projectReleased = opts.projectId != null ? releasedMap.get(opts.projectId) ?? [] : [];
    const latestFromProject = projectReleased.length
      ? (projectReleased[projectReleased.length - 1]!.version || projectReleased[projectReleased.length - 1]!.name)
      : null;

    return {
      items,
      latestProductVersion: latestFromProject ?? currentInstalled?.latestProductVersion ?? items[0]?.latestProductVersion ?? null,
      currentInstalled,
      canManage,
    };
  });
}

/** Создать запись о поставке релиза заказчику (с автозаполнением из релиза при необходимости). */
export async function createCustomerDelivery(
  input: CreateDeliveryInput,
  viewer: Viewer,
): Promise<CustomerDeliveryItem> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    if (!(await can('task', viewer.role, 'create'))) {
      throw httpError(403, 'Недостаточно прав для создания поставки');
    }
    const acc = await accountId();
    await assertProjectAccess(input.projectId, viewer);
    await assertMayChangeTask(input.projectId, viewer.userId);

    const customerRecordId = input.customerRecordId !== undefined
      ? input.customerRecordId
      : await projectDefaultCounterparty(acc, input.projectId);
    await assertOptionalCustomerVisible(viewer, customerRecordId);
    await assertOptionalContractVisible(acc, viewer, input.contractRecordId);
    const releaseHead = await assertOptionalReleaseVisible(viewer, input.releaseId);

    const shouldAutoFill = releaseHead != null && input.autoFillFromRelease !== false
      && input.composition === undefined && input.knownIssues === undefined;
    const prefill = shouldAutoFill
      ? await prefillDeliveryFromRelease(releaseHead.id, viewer)
      : null;

    const versionLabel = (input.versionLabel?.trim() || prefill?.versionLabel || releaseHead?.version || releaseHead?.name || '')
      .slice(0, MAX_VERSION_LABEL_LEN);
    if (!versionLabel) throw httpError(400, 'Укажите версию поставки');

    const environment = (input.environment?.trim() || 'prod').slice(0, MAX_ENVIRONMENT_LEN);
    const status: DeliveryStatus = input.status ?? 'planned';
    const deliveredAt = input.deliveredAt !== undefined
      ? (input.deliveredAt ? toIso(input.deliveredAt) : null)
      : (status === 'delivered' ? new Date().toISOString() : null);
    const composition = input.composition !== undefined
      ? normalizeComposition(input.composition)
      : (prefill?.composition ?? []);
    const checklist = input.checklist !== undefined
      ? normalizeChecklist(input.checklist)
      : (prefill?.defaultChecklist ?? DEFAULT_DELIVERY_CHECKLIST.map((x) => ({ ...x })));
    const instructions = (input.instructions ?? '').trim().slice(0, MAX_INSTRUCTIONS_LEN);
    const knownIssues = input.knownIssues !== undefined
      ? input.knownIssues.trim().slice(0, MAX_KNOWN_ISSUES_LEN)
      : (prefill?.knownIssues ?? '');

    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO dev_customer_deliveries (
         account_id, project_id, customer_record_id, contract_record_id, release_id,
         version_label, environment, delivered_at, status, composition, checklist,
         instructions, known_issues, created_by
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12,$13,$14)
       RETURNING id`,
      [
        acc,
        input.projectId,
        customerRecordId ?? null,
        input.contractRecordId ?? null,
        input.releaseId ?? null,
        versionLabel,
        environment,
        deliveredAt,
        status,
        JSON.stringify(composition),
        JSON.stringify(checklist),
        instructions,
        knownIssues,
        viewer.userId,
      ],
    );
    const createdId = Number(rows[0]!.id);
    const raw = (await pool.query<RawDeliveryRow>(
      `${SELECT_DELIVERY_SQL} WHERE d.account_id = $1 AND d.id = $2`,
      [acc, createdId],
    )).rows[0];
    if (!raw) throw httpError(500, 'Поставка не найдена после сохранения');
    return (await enrichDeliveries(acc, viewer, [raw]))[0]!;
  });
}

/** Обновить поставку заказчику (статус, состав, чек-лист, инструкцию, известные ограничения). */
export async function updateCustomerDelivery(
  id: number,
  input: UpdateDeliveryInput,
  viewer: Viewer,
): Promise<CustomerDeliveryItem> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    if (!(await can('task', viewer.role, 'edit'))) {
      throw httpError(403, 'Недостаточно прав для редактирования поставки');
    }
    const acc = await accountId();
    const existing = (await pool.query<RawDeliveryRow>(
      `${SELECT_DELIVERY_SQL} WHERE d.account_id = $1 AND d.id = $2`,
      [acc, id],
    )).rows[0];
    if (!existing) throw httpError(404, 'Поставка не найдена');

    const projectId = Number(existing.projectId);
    await assertProjectAccess(projectId, viewer);
    await assertMayChangeTask(projectId, viewer.userId);

    if (input.customerRecordId !== undefined) await assertOptionalCustomerVisible(viewer, input.customerRecordId);
    if (input.contractRecordId !== undefined) await assertOptionalContractVisible(acc, viewer, input.contractRecordId);
    if (input.releaseId !== undefined) await assertOptionalReleaseVisible(viewer, input.releaseId);

    const nextVersion = input.versionLabel !== undefined ? input.versionLabel.trim().slice(0, MAX_VERSION_LABEL_LEN) : existing.versionLabel;
    if (!nextVersion) throw httpError(400, 'Укажите версию поставки');
    const nextEnv = input.environment !== undefined ? input.environment.trim().slice(0, MAX_ENVIRONMENT_LEN) : existing.environment;
    if (!nextEnv) throw httpError(400, 'Укажите среду поставки');

    const nextStatus = input.status ?? existing.status;
    let nextDeliveredAt = input.deliveredAt !== undefined
      ? (input.deliveredAt ? toIso(input.deliveredAt) : null)
      : (existing.deliveredAt != null ? toIso(existing.deliveredAt) : null);
    if (nextStatus === 'delivered' && nextDeliveredAt == null) {
      nextDeliveredAt = new Date().toISOString();
    }

    const nextComposition = input.composition !== undefined
      ? normalizeComposition(input.composition)
      : normalizeComposition(existing.composition);
    const nextChecklist = input.checklist !== undefined
      ? normalizeChecklist(input.checklist)
      : normalizeChecklist(existing.checklist);
    const nextInstructions = input.instructions !== undefined
      ? input.instructions.trim().slice(0, MAX_INSTRUCTIONS_LEN)
      : (existing.instructions ?? '');
    const nextKnownIssues = input.knownIssues !== undefined
      ? input.knownIssues.trim().slice(0, MAX_KNOWN_ISSUES_LEN)
      : (existing.knownIssues ?? '');
    const nextCustomerId = input.customerRecordId !== undefined
      ? input.customerRecordId
      : (existing.customerRecordId != null ? Number(existing.customerRecordId) : null);
    const nextContractId = input.contractRecordId !== undefined
      ? input.contractRecordId
      : (existing.contractRecordId != null ? Number(existing.contractRecordId) : null);
    const existingReleaseId = existing.releaseId != null ? Number(existing.releaseId) : null;
    const nextReleaseId = await resolveNextReleaseId(existingReleaseId, input.releaseId, viewer);

    await pool.query(
      `UPDATE dev_customer_deliveries
          SET customer_record_id = $3,
              contract_record_id = $4,
              release_id = $5,
              version_label = $6,
              environment = $7,
              delivered_at = $8,
              status = $9,
              composition = $10::jsonb,
              checklist = $11::jsonb,
              instructions = $12,
              known_issues = $13,
              updated_at = now()
        WHERE account_id = $1 AND id = $2`,
      [
        acc,
        id,
        nextCustomerId,
        nextContractId,
        nextReleaseId,
        nextVersion,
        nextEnv,
        nextDeliveredAt,
        nextStatus,
        JSON.stringify(nextComposition),
        JSON.stringify(nextChecklist),
        nextInstructions,
        nextKnownIssues,
      ],
    );

    const updated = (await pool.query<RawDeliveryRow>(
      `${SELECT_DELIVERY_SQL} WHERE d.account_id = $1 AND d.id = $2`,
      [acc, id],
    )).rows[0];
    if (!updated) throw httpError(404, 'Поставка не найдена');
    return (await enrichDeliveries(acc, viewer, [updated]))[0]!;
  });
}

/** Быстрое переключение пункта чек-листа поставки (#449, #700). */
export async function toggleDeliveryChecklistItem(
  deliveryId: number,
  itemId: string,
  done: boolean,
  viewer: Viewer,
): Promise<CustomerDeliveryItem> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    if (!(await can('task', viewer.role, 'edit'))) {
      throw httpError(403, 'Недостаточно прав для изменения чек-листа');
    }
    const acc = await accountId();
    const existing = (await pool.query<{ projectId: string }>(
      `SELECT project_id AS "projectId"
         FROM dev_customer_deliveries
        WHERE account_id = $1 AND id = $2`,
      [acc, deliveryId],
    )).rows[0];
    if (!existing) throw httpError(404, 'Поставка не найдена');

    const projectId = Number(existing.projectId);
    await assertProjectAccess(projectId, viewer);
    await assertMayChangeTask(projectId, viewer.userId);

    const updated = await tx(async (c) => {
      const locked = (await c.query<{ checklist: unknown }>(
        `SELECT checklist
           FROM dev_customer_deliveries
          WHERE account_id = $1 AND id = $2
          FOR UPDATE`,
        [acc, deliveryId],
      )).rows[0];
      if (!locked) throw httpError(404, 'Поставка не найдена');

      const checklist = normalizeChecklist(locked.checklist);
      const idx = checklist.findIndex((item) => item.id === itemId);
      if (idx < 0) throw httpError(404, 'Пункт чек-листа не найден');
      const nextChecklist = checklist.map((item, i) => (i === idx ? { ...item, done } : item));

      await c.query(
        `UPDATE dev_customer_deliveries SET checklist = $3::jsonb, updated_at = now()
          WHERE account_id = $1 AND id = $2`,
        [acc, deliveryId, JSON.stringify(nextChecklist)],
      );
      const row = (await c.query<RawDeliveryRow>(
        `${SELECT_DELIVERY_SQL} WHERE d.account_id = $1 AND d.id = $2`,
        [acc, deliveryId],
      )).rows[0];
      if (!row) throw httpError(404, 'Поставка не найдена');
      return row;
    });
    return (await enrichDeliveries(acc, viewer, [updated]))[0]!;
  });
}

/** Удалить запись о поставке. */
export async function deleteCustomerDelivery(id: number, viewer: Viewer): Promise<{ ok: true }> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    if (!(await can('task', viewer.role, 'edit'))) {
      throw httpError(403, 'Недостаточно прав для удаления поставки');
    }
    const acc = await accountId();
    const existing = (await pool.query<{ project_id: string }>(
      `SELECT project_id FROM dev_customer_deliveries WHERE account_id = $1 AND id = $2`,
      [acc, id],
    )).rows[0];
    if (!existing) throw httpError(404, 'Поставка не найдена');
    const projectId = Number(existing.project_id);
    await assertProjectAccess(projectId, viewer);
    await assertMayChangeTask(projectId, viewer.userId);
    await pool.query(`DELETE FROM dev_customer_deliveries WHERE account_id = $1 AND id = $2`, [acc, id]);
    return { ok: true };
  });
}

/** Список обещаний заказчику с вычислением риска и просрочки (#418). */
export async function listCustomerPromises(
  viewer: Viewer,
  opts: {
    projectId?: number;
    customerRecordId?: number;
    contractRecordId?: number;
    releaseId?: number;
    status?: PromiseStatus;
  } = {},
): Promise<PromisesListResult> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    if (opts.projectId != null) await assertProjectAccess(opts.projectId, viewer);
    if (opts.customerRecordId != null) await assertOptionalCustomerVisible(viewer, opts.customerRecordId);
    if (opts.contractRecordId != null) await assertOptionalContractVisible(acc, viewer, opts.contractRecordId);
    if (opts.releaseId != null) await assertOptionalReleaseVisible(viewer, opts.releaseId);

    const where: string[] = ['p.account_id = $1'];
    const params: unknown[] = [acc];
    if (opts.projectId != null) {
      params.push(opts.projectId);
      where.push(`p.project_id = $${params.length}`);
    }
    if (opts.customerRecordId != null) {
      params.push(opts.customerRecordId);
      where.push(`p.customer_record_id = $${params.length}`);
    }
    if (opts.contractRecordId != null) {
      params.push(opts.contractRecordId);
      where.push(`p.contract_record_id = $${params.length}`);
    }
    if (opts.releaseId != null) {
      params.push(opts.releaseId);
      where.push(`p.release_id = $${params.length}`);
    }

    const [rowsRes, canManage] = await Promise.all([
      pool.query<RawPromiseRow>(
        `${SELECT_PROMISE_SQL}
          WHERE ${where.join(' AND ')}
          ORDER BY (p.status = 'delivered') ASC, p.promised_date ASC NULLS LAST, p.id DESC
          LIMIT 200`,
        params,
      ),
      computeCanManage(viewer, opts.projectId),
    ]);

    let visibleRows = rowsRes.rows;
    if (opts.projectId == null && visibleRows.length) {
      const titles = await visibleProjectTitles(viewer, visibleRows.map((r) => Number(r.projectId)));
      visibleRows = visibleRows.filter((r) => titles.has(Number(r.projectId)));
    }

    const allItems = await enrichPromises(acc, viewer, visibleRows);
    const counts: PromisesCounts = {
      all: allItems.length,
      open: allItems.filter((i) => i.effectiveStatus === 'open').length,
      atRisk: allItems.filter((i) => i.effectiveStatus === 'at_risk').length,
      missed: allItems.filter((i) => i.effectiveStatus === 'missed').length,
      delivered: allItems.filter((i) => i.effectiveStatus === 'delivered').length,
    };
    const items = opts.status ? allItems.filter((i) => i.effectiveStatus === opts.status) : allItems;
    return { items, counts, canManage };
  });
}

/** Создать обещание заказчику (#418). */
export async function createCustomerPromise(
  input: CreatePromiseInput,
  viewer: Viewer,
): Promise<CustomerPromiseItem> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    if (!(await can('task', viewer.role, 'create'))) {
      throw httpError(403, 'Недостаточно прав для создания обещания');
    }
    const acc = await accountId();
    await assertProjectAccess(input.projectId, viewer);
    await assertMayChangeTask(input.projectId, viewer.userId);

    const title = input.title.trim().slice(0, MAX_PROMISE_TITLE_LEN);
    if (!title) throw httpError(400, 'Укажите суть обещания');

    const customerRecordId = input.customerRecordId !== undefined
      ? input.customerRecordId
      : await projectDefaultCounterparty(acc, input.projectId);
    await assertOptionalCustomerVisible(viewer, customerRecordId);
    await assertOptionalContractVisible(acc, viewer, input.contractRecordId);
    await assertOptionalReleaseVisible(viewer, input.releaseId);

    const promisedDate = toDateOnly(input.promisedDate);
    const status: PromiseStatus = input.status ?? 'open';
    const notes = (input.notes ?? '').trim().slice(0, MAX_PROMISE_NOTES_LEN);

    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO dev_customer_promises (
         account_id, project_id, customer_record_id, contract_record_id, release_id,
         title, promised_date, status, notes, created_by
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       RETURNING id`,
      [
        acc,
        input.projectId,
        customerRecordId ?? null,
        input.contractRecordId ?? null,
        input.releaseId ?? null,
        title,
        promisedDate,
        status,
        notes,
        viewer.userId,
      ],
    );
    const createdId = Number(rows[0]!.id);
    const raw = (await pool.query<RawPromiseRow>(
      `${SELECT_PROMISE_SQL} WHERE p.account_id = $1 AND p.id = $2`,
      [acc, createdId],
    )).rows[0];
    if (!raw) throw httpError(500, 'Обещание не найдено после сохранения');
    return (await enrichPromises(acc, viewer, [raw]))[0]!;
  });
}

/** Обновить обещание заказчику (#418). */
export async function updateCustomerPromise(
  id: number,
  input: UpdatePromiseInput,
  viewer: Viewer,
): Promise<CustomerPromiseItem> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    if (!(await can('task', viewer.role, 'edit'))) {
      throw httpError(403, 'Недостаточно прав для редактирования обещания');
    }
    const acc = await accountId();
    const existing = (await pool.query<RawPromiseRow>(
      `${SELECT_PROMISE_SQL} WHERE p.account_id = $1 AND p.id = $2`,
      [acc, id],
    )).rows[0];
    if (!existing) throw httpError(404, 'Обещание не найдено');

    const projectId = Number(existing.projectId);
    await assertProjectAccess(projectId, viewer);
    await assertMayChangeTask(projectId, viewer.userId);

    if (input.customerRecordId !== undefined) await assertOptionalCustomerVisible(viewer, input.customerRecordId);
    if (input.contractRecordId !== undefined) await assertOptionalContractVisible(acc, viewer, input.contractRecordId);
    if (input.releaseId !== undefined) await assertOptionalReleaseVisible(viewer, input.releaseId);

    const nextTitle = input.title !== undefined ? input.title.trim().slice(0, MAX_PROMISE_TITLE_LEN) : existing.title;
    if (!nextTitle) throw httpError(400, 'Укажите суть обещания');
    const nextDate = input.promisedDate !== undefined ? toDateOnly(input.promisedDate) : toDateOnly(existing.promisedDate);
    const nextStatus = input.status ?? existing.status;
    const nextNotes = input.notes !== undefined ? input.notes.trim().slice(0, MAX_PROMISE_NOTES_LEN) : (existing.notes ?? '');
    const nextCustomerId = input.customerRecordId !== undefined
      ? input.customerRecordId
      : (existing.customerRecordId != null ? Number(existing.customerRecordId) : null);
    const nextContractId = input.contractRecordId !== undefined
      ? input.contractRecordId
      : (existing.contractRecordId != null ? Number(existing.contractRecordId) : null);
    const existingReleaseId = existing.releaseId != null ? Number(existing.releaseId) : null;
    const nextReleaseId = await resolveNextReleaseId(existingReleaseId, input.releaseId, viewer);

    await pool.query(
      `UPDATE dev_customer_promises
          SET customer_record_id = $3,
              contract_record_id = $4,
              release_id = $5,
              title = $6,
              promised_date = $7,
              status = $8,
              notes = $9,
              updated_at = now()
        WHERE account_id = $1 AND id = $2`,
      [acc, id, nextCustomerId, nextContractId, nextReleaseId, nextTitle, nextDate, nextStatus, nextNotes],
    );

    const updated = (await pool.query<RawPromiseRow>(
      `${SELECT_PROMISE_SQL} WHERE p.account_id = $1 AND p.id = $2`,
      [acc, id],
    )).rows[0];
    if (!updated) throw httpError(404, 'Обещание не найдена');
    return (await enrichPromises(acc, viewer, [updated]))[0]!;
  });
}

/** Удалить обещание заказчику. */
export async function deleteCustomerPromise(id: number, viewer: Viewer): Promise<{ ok: true }> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    if (!(await can('task', viewer.role, 'edit'))) {
      throw httpError(403, 'Недостаточно прав для удаления обещания');
    }
    const acc = await accountId();
    const existing = (await pool.query<{ project_id: string }>(
      `SELECT project_id FROM dev_customer_promises WHERE account_id = $1 AND id = $2`,
      [acc, id],
    )).rows[0];
    if (!existing) throw httpError(404, 'Обещание не найдено');
    const projectId = Number(existing.project_id);
    await assertProjectAccess(projectId, viewer);
    await assertMayChangeTask(projectId, viewer.userId);
    await pool.query(`DELETE FROM dev_customer_promises WHERE account_id = $1 AND id = $2`, [acc, id]);
    return { ok: true };
  });
}

/**
 * Сводка поставок и обещаний для карточки CRM (Контрагент или Договор) (#418).
 * Показывает текущие установленные версии (с отставанием) и рискующие/просроченные обещания.
 */
export async function getCustomerDeliverySummary(
  customerOrContractId: number,
  viewer: Viewer,
): Promise<CustomerDeliverySummary> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    const rec = await getRecord(customerOrContractId, viewer);
    if (!rec) throw httpError(404, 'Запись не найдена');

    const objKey = rec.objectTypeKey;
    if (objKey !== 'counterparty' && objKey !== 'contact' && objKey !== 'contract') {
      throw httpError(400, 'Сводка поставок доступна для контрагентов и договоров');
    }

    const contractId = objKey === 'contract' ? customerOrContractId : null;
    const customerId = objKey === 'contract'
      ? (rec.counterpartyId != null ? Number(rec.counterpartyId) : null)
      : customerOrContractId;

    const delConds: string[] = [];
    const promConds: string[] = [];
    const params: unknown[] = [acc];

    if (contractId != null) {
      params.push(contractId);
      const p = `$${params.length}`;
      delConds.push(`d.contract_record_id = ${p}`);
      promConds.push(`p.contract_record_id = ${p}`);
    }
    if (customerId != null) {
      params.push(customerId);
      const p = `$${params.length}`;
      delConds.push(`d.customer_record_id = ${p}`);
      delConds.push(`EXISTS (SELECT 1 FROM records pr WHERE pr.id = d.project_id AND pr.account_id = d.account_id AND pr.counterparty_id = ${p} AND pr.deleted_at IS NULL)`);
      promConds.push(`p.customer_record_id = ${p}`);
      promConds.push(`EXISTS (SELECT 1 FROM records pr WHERE pr.id = p.project_id AND pr.account_id = p.account_id AND pr.counterparty_id = ${p} AND pr.deleted_at IS NULL)`);
    }

    if (!delConds.length) {
      return {
        recordId: customerOrContractId,
        recordType: objKey,
        customerName: rec.title,
        installedVersions: [],
        deliveries: [],
        promises: [],
        stats: { totalDeliveries: 0, maxVersionsBehind: 0, openPromises: 0, atRiskPromises: 0, missedPromises: 0 },
      };
    }

    const [delRes, promRes] = await Promise.all([
      pool.query<RawDeliveryRow>(
        `${SELECT_DELIVERY_SQL}
          WHERE d.account_id = $1 AND (${delConds.join(' OR ')})
          ORDER BY d.delivered_at DESC NULLS FIRST, d.id DESC
          LIMIT 100`,
        params,
      ),
      pool.query<RawPromiseRow>(
        `${SELECT_PROMISE_SQL}
          WHERE p.account_id = $1 AND (${promConds.join(' OR ')})
          ORDER BY (p.status = 'delivered') ASC, p.promised_date ASC NULLS LAST, p.id DESC
          LIMIT 100`,
        params,
      ),
    ]);

    const allProjIds = [
      ...delRes.rows.map((r) => Number(r.projectId)),
      ...promRes.rows.map((r) => Number(r.projectId)),
    ];
    const visibleProjs = await visibleProjectTitles(viewer, allProjIds);
    const visDelRows = delRes.rows.filter((r) => visibleProjs.has(Number(r.projectId)));
    const visPromRows = promRes.rows.filter((r) => visibleProjs.has(Number(r.projectId)));

    const [deliveries, promises] = await Promise.all([
      enrichDeliveries(acc, viewer, visDelRows),
      enrichPromises(acc, viewer, visPromRows),
    ]);

    const installedByKey = new Map<string, CustomerDeliveryItem>();
    for (const d of deliveries) {
      if (d.status !== 'delivered') continue;
      const key = `${d.projectId}:${d.environment}`;
      const existing = installedByKey.get(key);
      if (!existing || (d.deliveredAt ?? '') > (existing.deliveredAt ?? '')) {
        installedByKey.set(key, d);
      }
    }
    const installedVersions = [...installedByKey.values()];

    return {
      recordId: customerOrContractId,
      recordType: objKey,
      customerName: rec.title,
      installedVersions,
      deliveries,
      promises,
      stats: {
        totalDeliveries: deliveries.length,
        maxVersionsBehind: installedVersions.reduce((max, d) => Math.max(max, d.versionsBehind), 0),
        openPromises: promises.filter((p) => p.effectiveStatus === 'open').length,
        atRiskPromises: promises.filter((p) => p.effectiveStatus === 'at_risk').length,
        missedPromises: promises.filter((p) => p.effectiveStatus === 'missed').length,
      },
    };
  });
}
