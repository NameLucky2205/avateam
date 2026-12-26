import { createHash } from 'node:crypto';
import type { z } from 'zod';
import {
  buildWorkflowHomeCsv, buildWorkflowHomePage, selectWorkflowHomeRows, workflowHomeNeighbors,
  type WorkflowHomePage, type WorkflowHomeQuery, type WorkflowHomeLinkTargetsQuery,
  type WorkflowHomeLinkTargetsPage, workflowHomeExportSchema, workflowHomeNeighborsSchema,
} from '@avateam/shared';
import type { Viewer } from '../records.js';
import { accountId } from '../metamodel.js';
import { workflowHomeSnapshot, type WorkflowHomeSnapshot } from './home.js';
import { createWorkflowReadGate } from './read-gate.js';

type ExportQuery = z.infer<typeof workflowHomeExportSchema>;
type NeighborsQuery = z.infer<typeof workflowHomeNeighborsSchema>;
const MAX_EXPORT_ROWS = 20_000;
const MAX_EXPORT_BYTES = 20 * 1024 * 1024;
const collator = new Intl.Collator('ru', { numeric: true, sensitivity: 'base' });
const reads = createWorkflowReadGate();

async function read<T>(viewer: Viewer, signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
  signal?.throwIfAborted();
  const tenant = await accountId();
  return reads.run(`${tenant}:${viewer.userId}`, signal, async () => {
    signal?.throwIfAborted();
    return work();
  });
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => [key, canonical(item)]));
  }
  return value;
}

/** Only the already-authorized projection is fingerprinted; nothing is cached between requests. */
export function workflowHomeRevision(snapshot: WorkflowHomeSnapshot): string {
  const byId = <T extends { id: number }>(rows: readonly T[]): T[] => [...rows].sort((a, b) => a.id - b.id);
  return createHash('sha256').update(JSON.stringify(canonical({
    cases: byId(snapshot.cases), invoices: byId(snapshot.invoices), parties: byId(snapshot.parties), stages: snapshot.stages,
  }))).digest('hex');
}

async function prepare(viewer: Viewer, query: Pick<WorkflowHomeQuery, 'scope' | 'revision'>, signal?: AbortSignal) {
  const snapshot = await workflowHomeSnapshot(viewer, query.scope);
  signal?.throwIfAborted();
  const revision = workflowHomeRevision(snapshot);
  if (query.revision && query.revision !== revision) {
    throw Object.assign(new Error('Список изменился. Обновите его с первой страницы.'), {
      status: 409, code: 'WORKFLOW_SNAPSHOT_CHANGED',
    });
  }
  return { snapshot, revision };
}

export async function queryWorkflowHome(viewer: Viewer, query: WorkflowHomeQuery, signal?: AbortSignal): Promise<WorkflowHomePage> {
  return read(viewer, signal, async () => {
    const { snapshot, revision } = await prepare(viewer, query, signal);
    return { ...buildWorkflowHomePage(snapshot, query, viewer.userId), revision };
  });
}

/** Export is explicitly requested and covers every filtered row, independently of the visible page. */
export async function exportWorkflowHome(viewer: Viewer, query: ExportQuery, signal?: AbortSignal): Promise<{ csv: string; count: number }> {
  return read(viewer, signal, async () => {
    const { snapshot } = await prepare(viewer, query, signal);
    if (selectWorkflowHomeRows(snapshot, query, viewer.userId).length > MAX_EXPORT_ROWS) {
      throw Object.assign(new Error('В выгрузке больше 20 000 строк. Уточните фильтры и повторите экспорт.'), { status: 413 });
    }
    const result = buildWorkflowHomeCsv(snapshot, query, query.columns, viewer.userId);
    if (Buffer.byteLength(result.csv, 'utf8') > MAX_EXPORT_BYTES) {
      throw Object.assign(new Error('Выгрузка превышает 20 МиБ. Уточните фильтры и повторите экспорт.'), { status: 413 });
    }
    return result;
  });
}

export async function workflowHomeCaseNeighbors(viewer: Viewer, query: NeighborsQuery, signal?: AbortSignal) {
  return read(viewer, signal, async () => {
    const { snapshot } = await prepare(viewer, query, signal);
    return workflowHomeNeighbors(snapshot, query, query.caseId, viewer.userId);
  });
}

/** Linking a 1C contract must also find authorized cases outside the currently visible page. */
export async function workflowHomeLinkTargets(viewer: Viewer, query: WorkflowHomeLinkTargetsQuery, signal?: AbortSignal): Promise<WorkflowHomeLinkTargetsPage> {
  return read(viewer, signal, async () => {
    const snapshot = await workflowHomeSnapshot(viewer, query.scope);
    signal?.throwIfAborted();
    const search = query.search.trim().toLocaleLowerCase('ru');
    const matches = snapshot.cases.filter(item => item.partyId === query.partyId
      && (!search || `${item.title} ${item.contractNumber ?? ''}`.toLocaleLowerCase('ru').includes(search)))
      .sort((a, b) => collator.compare(a.title, b.title) || a.id - b.id);
    const rows = matches.slice(query.offset, query.offset + query.limit).map(({ id, title, kind }) => ({ id, title, kind }));
    const next = query.offset + rows.length;
    return { rows, total: matches.length, nextOffset: next < matches.length ? next : null };
  });
}
