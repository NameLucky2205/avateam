// Клиент API поставок релизов заказчикам и обещаний (GitLab #418, #449).
import { req } from '../http';

export type DeliveryStatus = 'planned' | 'delivered' | 'rolled_back';
export type DeliveryChecklistPhase = 'install' | 'upgrade' | 'rollback';
export type DeliveryCompositionKind = 'feature' | 'fix' | 'change' | 'other';
export type PromiseStatus = 'open' | 'delivered' | 'at_risk' | 'missed';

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

export interface CreateDeliveryPayload {
  projectId: number;
  customerRecordId?: number | null;
  contractRecordId?: number | null;
  releaseId?: number | null;
  versionLabel?: string;
  environment?: string;
  deliveredAt?: string | null;
  status?: DeliveryStatus;
  composition?: Array<{ recordId?: number | null; key?: string | null; title: string; kind?: DeliveryCompositionKind }>;
  checklist?: Array<{ id?: string; text: string; done?: boolean; phase?: DeliveryChecklistPhase }>;
  instructions?: string;
  knownIssues?: string;
  autoFillFromRelease?: boolean;
}

export interface UpdateDeliveryPayload {
  customerRecordId?: number | null;
  contractRecordId?: number | null;
  releaseId?: number | null;
  versionLabel?: string;
  environment?: string;
  deliveredAt?: string | null;
  status?: DeliveryStatus;
  composition?: Array<{ recordId?: number | null; key?: string | null; title: string; kind?: DeliveryCompositionKind }>;
  checklist?: Array<{ id?: string; text: string; done?: boolean; phase?: DeliveryChecklistPhase }>;
  instructions?: string;
  knownIssues?: string;
}

export interface CreatePromisePayload {
  projectId: number;
  customerRecordId?: number | null;
  contractRecordId?: number | null;
  releaseId?: number | null;
  title: string;
  promisedDate?: string | null;
  status?: PromiseStatus;
  notes?: string;
}

export interface UpdatePromisePayload {
  customerRecordId?: number | null;
  contractRecordId?: number | null;
  releaseId?: number | null;
  title?: string;
  promisedDate?: string | null;
  status?: PromiseStatus;
  notes?: string;
}

export const devDeliveriesApi = {
  list: (q: { projectId?: number; customerRecordId?: number; contractRecordId?: number; releaseId?: number; status?: DeliveryStatus }) => {
    const params = new URLSearchParams();
    if (q.projectId != null) params.set('projectId', String(q.projectId));
    if (q.customerRecordId != null) params.set('customerRecordId', String(q.customerRecordId));
    if (q.contractRecordId != null) params.set('contractRecordId', String(q.contractRecordId));
    if (q.releaseId != null) params.set('releaseId', String(q.releaseId));
    if (q.status) params.set('status', q.status);
    const qs = params.toString();
    return req<DeliveriesListResult>(`/api/dev/deliveries${qs ? `?${qs}` : ''}`);
  },
  releasePrefill: (releaseId: number) =>
    req<ReleaseDeliveryPrefill>(`/api/dev/deliveries/release-prefill/${releaseId}`),
  byCustomer: (customerOrContractId: number) =>
    req<CustomerDeliverySummary>(`/api/dev/deliveries/by-customer/${customerOrContractId}`),
  create: (body: CreateDeliveryPayload) =>
    req<CustomerDeliveryItem>('/api/dev/deliveries', { method: 'POST', body: JSON.stringify(body) }),
  update: (id: number, patch: UpdateDeliveryPayload) =>
    req<CustomerDeliveryItem>(`/api/dev/deliveries/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  toggleChecklist: (deliveryId: number, itemId: string, done: boolean) =>
    req<CustomerDeliveryItem>(`/api/dev/deliveries/${deliveryId}/checklist/${encodeURIComponent(itemId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ done }),
    }),
  remove: (id: number) =>
    req<{ ok: true }>(`/api/dev/deliveries/${id}`, { method: 'DELETE' }),

  listPromises: (q: { projectId?: number; customerRecordId?: number; contractRecordId?: number; releaseId?: number; status?: PromiseStatus }) => {
    const params = new URLSearchParams();
    if (q.projectId != null) params.set('projectId', String(q.projectId));
    if (q.customerRecordId != null) params.set('customerRecordId', String(q.customerRecordId));
    if (q.contractRecordId != null) params.set('contractRecordId', String(q.contractRecordId));
    if (q.releaseId != null) params.set('releaseId', String(q.releaseId));
    if (q.status) params.set('status', q.status);
    const qs = params.toString();
    return req<PromisesListResult>(`/api/dev/promises${qs ? `?${qs}` : ''}`);
  },
  createPromise: (body: CreatePromisePayload) =>
    req<CustomerPromiseItem>('/api/dev/promises', { method: 'POST', body: JSON.stringify(body) }),
  updatePromise: (id: number, patch: UpdatePromisePayload) =>
    req<CustomerPromiseItem>(`/api/dev/promises/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  removePromise: (id: number) =>
    req<{ ok: true }>(`/api/dev/promises/${id}`, { method: 'DELETE' }),
};
