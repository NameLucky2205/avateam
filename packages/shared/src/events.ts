// Таксономия доменных событий (событийное ядро). Сценарии — их потребители.

export type DomainEventType =
  | 'record.created'
  | 'record.updated'
  | 'record.status_changed'
  | 'record.sla_breached'
  | 'record.field_changed'
  | 'record.assignee_changed'
  | 'record.deleted'
  | 'record.restored'
  | 'action.added'
  | 'message.received'
  | 'data_tag.entry.created'
  | 'data_tag.entry.updated'
  | 'data_tag.entry.deleted';

export interface DomainEvent<P = Record<string, unknown>> {
  id: number;
  accountId: number;
  aggregateType: 'record' | 'action';
  aggregateId: number;
  type: DomainEventType;
  payload: P;
  actorId: number | null;
  occurredAt: string;
}

export interface RecordStatusChangedPayload {
  recordId: number;
  fromStatusId: number | null;
  toStatusId: number | null;
}

export interface RecordFieldChangedPayload {
  recordId: number;
  changed: string[]; // ключи изменённых полей
}

export interface RecordAssigneeChangedPayload {
  recordId: number;
  action: 'added' | 'removed';
  userId: number;
  role: string;
}

export interface ActionAddedPayload {
  recordId: number;
  actionId?: number;
  actionType: string;
}
