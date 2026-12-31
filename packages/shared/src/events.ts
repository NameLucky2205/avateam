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
