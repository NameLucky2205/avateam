// Человекочитаемые русские подписи событий, полей и системных кодов для «Хроники».
//
// Бэкенд отдаёт сырые ключи record_actions.type, payload->'changes'->'key' и
// payload->>'kind' (например, sla_escalation, severity, component, environment).
// Здесь держим единые словари локализации, чтобы в ленте «Хроники» не
// появлялись технические английские идентификаторы.
import type { ChronicleItem } from '../api';
import { i18n, t } from '@/i18n';

/** Подписи типов действий (record_actions.type). */
export const CHRONICLE_TYPE_LABELS: Readonly<Record<string, string>> = {
  comment: i18n('комментарий'),
  status_change: i18n('сменил статус'),
  status_changed: i18n('сменил статус'),
  message: i18n('сообщение'),
  email: i18n('письмо'),
  call: i18n('звонок'),
  field_change: i18n('изменил поле'),
  system: i18n('событие'),
  data_tag: i18n('метка данных'),
  sla_escalation: i18n('эскалация SLA'),
  sla_breached: i18n('просрочка SLA'),
  sla_warning: i18n('предупреждение SLA'),
};

/** Названия типов записей в именительном падеже — для записей без заголовка. */
export const CHRONICLE_OBJECT_LABELS: Readonly<Record<string, string>> = {
  task: i18n('Задача'),
  deal: i18n('Сделка'),
  contract: i18n('Договор'),
  contact: i18n('Контакт'),
  company: i18n('Компания'),
  counterparty: i18n('Контрагент'),
  project: i18n('Проект'),
  ticket: i18n('Обращение'),
  lead: i18n('Лид'),
  invoice: i18n('Счёт'),
  meeting: i18n('Встреча'),
};

/** Человекочитаемые названия полей в событиях field_change. */
export const CHRONICLE_FIELD_LABELS: Readonly<Record<string, string>> = {
  // Базовые поля записи
  title: i18n('Название'),
  description: i18n('Описание'),
  tags: i18n('Метки'),
  labels: i18n('Метки'),
  priority: i18n('Приоритет'),
  dueAt: i18n('Срок'),
  startAt: i18n('Старт'),
  reminderAt: i18n('Напоминание'),
  recurrence: i18n('Повтор'),
  teamId: i18n('Команда'),
  projectId: i18n('Проект'),
  parentId: i18n('Родитель'),
  counterpartyId: i18n('Контрагент'),
  assignees: i18n('Исполнители'),
  status: i18n('Статус'),
  statusId: i18n('Статус'),
  checklist: i18n('Чек-лист'),
  projectVisibility: i18n('Видимость проекта'),
  owner: i18n('Ответственный'),
  ownerId: i18n('Ответственный'),

  // Поля разработки и поддержки (Dev / Helpdesk / SLA)
  severity: i18n('Серьёзность'),
  component: i18n('Компонент'),
  environment: i18n('Окружение'),
  discipline: i18n('Дисциплина'),
  estimate: i18n('Оценка'),
  storyPoints: i18n('Оценка (SP)'),
  acceptance: i18n('Критерии приёмки'),
  slaDeadlineAt: i18n('Срок SLA'),
  sla_deadline_at: i18n('Срок SLA'),
  slaBreached: i18n('Просрочка SLA'),
  sla_breached: i18n('Просрочка SLA'),
  slaEscalation: i18n('Эскалация SLA'),
  sla_escalation: i18n('Эскалация SLA'),
  supportLine: i18n('Линия поддержки'),
  support_line: i18n('Линия поддержки'),
  releaseId: i18n('Релиз'),
  sprintId: i18n('Спринт'),
  milestoneId: i18n('Веха'),
  epicId: i18n('Эпик'),
  area: i18n('Область'),
  module: i18n('Модуль'),
  version: i18n('Версия'),

  // Поля CRM, сделок, договоров и контактов
  amount: i18n('Сумма'),
  currency: i18n('Валюта'),
  probability: i18n('Вероятность'),
  source: i18n('Источник'),
  channel: i18n('Канал'),
  email: 'E-mail',
  phone: i18n('Телефон'),
  company: i18n('Компания'),
  inn: i18n('ИНН'),
  kpp: i18n('КПП'),
  ogrn: i18n('ОГРН'),
  address: i18n('Адрес'),
  position: i18n('Должность'),
  contractNumber: i18n('Номер договора'),
  contractDate: i18n('Дата договора'),
  startDate: i18n('Дата начала'),
  endDate: i18n('Дата окончания'),
  next_contact_date: i18n('Дата следующего контакта'),
  budget: i18n('Бюджет'),
};

/** Человекочитаемые названия видов системных событий (record_actions.payload->>'kind'). */
export const CHRONICLE_SYSTEM_KINDS: Readonly<Record<string, string>> = {
  column_move: i18n('перенос на доске'),
  board_add: i18n('добавление на доску'),
  board_remove: i18n('снятие с доски'),
  sla_escalation: i18n('Эскалация SLA'),
  sla_breached: i18n('Просрочка SLA'),
  sla_warning: i18n('Предупреждение SLA'),
  assignee: i18n('назначение исполнителя'),
  attachment: i18n('вложение'),
  blocker: i18n('блокер'),
  bug_report: i18n('баг-репорт'),
  cascade: i18n('каскадное обновление'),
  child: i18n('подзадача'),
  communication_handling: i18n('обработка обращения'),
  data_quality: i18n('качество данных'),
  delete_request: i18n('запрос на удаление'),
  dev_fix_notified: i18n('уведомление об исправлении'),
  document_compared: i18n('сравнение документов'),
  document_generated: i18n('формирование документа'),
  document_workflow_updated: i18n('обновление документооборота'),
  escalate_dev: i18n('эскалация в разработку'),
  escalated_from_ticket: i18n('создано из обращения'),
  followup: i18n('повторное обращение'),
  goal: i18n('цель'),
  helpdesk_responsible: i18n('ответственный поддержки'),
  idea_accepted: i18n('идея принята'),
  intake: i18n('разбор входящих'),
  meeting_outcome: i18n('итоги встречи'),
  merge: i18n('объединение записей'),
  move: i18n('смена типа записи'),
  owner_change: i18n('смена ответственного'),
  page: i18n('правка страницы'),
  project_roles: i18n('роли проекта'),
  recurrence: i18n('повтор задачи'),
  regression_created: i18n('создана регрессия'),
  regression_linked: i18n('связана регрессия'),
  regression_reopened: i18n('переоткрыта регрессия'),
  release: i18n('релиз'),
  release_carryover: i18n('перенос из релиза'),
  release_close_backlog: i18n('закрытие бэклога релиза'),
  return_reason: i18n('причина возврата'),
  scope_change: i18n('изменение объёма'),
  spam: i18n('спам'),
  sprint_unplanned: i18n('внеплановая задача спринта'),
  support_line: i18n('линия поддержки'),
  template: i18n('создание из шаблона'),
  trash: i18n('корзина'),
  version_feedback: i18n('отзыв по версии'),
};

export function chronicleTypeLabel(type: string): string {
  const label = CHRONICLE_TYPE_LABELS[type] ?? CHRONICLE_SYSTEM_KINDS[type];
  return label ? t(label) : type;
}

export function chronicleRecordLabel(it: Pick<ChronicleItem, 'recordTitle' | 'objectTypeKey' | 'recordId'>): string {
  if (it.recordTitle?.trim()) return it.recordTitle;
  const kind = t(CHRONICLE_OBJECT_LABELS[it.objectTypeKey] ?? t('Запись'));
  return t('{v0} без названия · #{v1}', { v0: kind, v1: it.recordId });
}

export function chronicleDetailsLabel(it: Pick<ChronicleItem, 'type' | 'details'>): string {
  const raw = (it.details ?? '').trim();
  if (!raw) return '';
  if (it.type === 'field_change') {
    return raw
      .split(',')
      .map((part) => {
        const key = part.trim();
        const label = CHRONICLE_FIELD_LABELS[key] ?? CHRONICLE_SYSTEM_KINDS[key];
        return label ? t(label) : key;
      })
      .join(', ');
  }
  if (it.type === 'system') {
    const label = CHRONICLE_SYSTEM_KINDS[raw] ?? CHRONICLE_FIELD_LABELS[raw];
    return label ? t(label) : raw;
  }
  return raw;
}
