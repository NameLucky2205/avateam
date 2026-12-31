// Типы и константы no-code конструктора WORKFLOW (автоматизаций) AVATEAM.
// Контракт согласован с бэк-агентом (workflows API). Без any — строгий TS.
//
// Идея (вдохновлено Twenty): «триггер → последовательность шагов с ветвлениями»
// плюс история запусков. Шаги рекурсивны через WfStep.then (ветка if).

import type { Component } from 'vue';
import {
  Zap,
  CalendarClock,
  MousePointerClick,
  CheckCircle2,
  PenLine,
  MessageSquarePlus,
  FilePlus2,
  Globe,
  Bot,
  Sparkles,
  Send,
  GitBranch,
} from '@/components/icons';
import { i18n, t as tr } from '@/i18n';

// --- доменные типы (формат хранения / API) ---

export type WfTriggerType = 'record_event' | 'manual' | 'schedule';
export type WfEvent =
  | 'created'
  | 'updated'
  | 'status_changed'
  | 'field_changed'
  | 'message_received'
  | 'sla_breached';

export interface WfTrigger {
  type: WfTriggerType;
  objectTypeKey?: string | null;
  event?: WfEvent | null;
  cron?: string | null;
}

export type WfStepType =
  | 'set_status'
  | 'set_field'
  | 'add_comment'
  | 'create_record'
  | 'http_request'
  | 'ai_agent'
  | 'ai_draft_comment'
  | 'channel_reply'
  | 'if';

export interface IfConditionItem {
  field: string;
  op: string;
  value: string;
}

export interface IfConditions {
  logic: 'AND' | 'OR';
  items: IfConditionItem[];
}

export interface WfStep {
  id: string;
  type: WfStepType;
  config: Record<string, unknown>;
  then?: WfStep[];
}

export interface Workflow {
  id: number;
  name: string;
  trigger: WfTrigger;
  steps: WfStep[];
  active: boolean;
  createdAt: string;
}

export type WorkflowRunStatus = 'success' | 'failed' | 'running';

export interface WorkflowStepLogEntry {
  stepId: string;
  type: string;
  status: string;
  detail?: string;
}

export interface WorkflowRun {
  id: number;
  workflowId: number;
  status: WorkflowRunStatus;
  stepLog: WorkflowStepLogEntry[];
  triggerEvent?: unknown;
  error?: string | null;
  startedAt: string;
  finishedAt?: string | null;
}

// payload для создания / обновления workflow
export interface WorkflowInput {
  name: string;
  trigger: WfTrigger;
  steps: WfStep[];
  active: boolean;
}

// --- общие справочные типы для селектов редактора ---

// элемент справочника «ключ → название» (тип объекта, статус, поле)
export interface KeyName {
  key: string;
  name: string;
}

// метаданные поля типа объекта для типизированных контролов set_field и if (#560, #489)
export interface FieldMeta extends KeyName {
  type?: string;
  options?: {
    values?: unknown[];
    directoryId?: number;
    [key: string]: unknown;
  } | null;
}

// мета типа объекта из GET /api/object-types/:key (нужны статусы и поля)
export interface ObjectTypeMeta {
  key: string;
  name: string;
  fields?: FieldMeta[];
  statuses?: KeyName[];
}

// Типы полей, которые нельзя установить плоским значением в шаге set_field (#560)
export const SET_FIELD_UNSUPPORTED_TYPES: ReadonlySet<string> = new Set([
  'calc',
  'period',
  'file',
  'location',
  'address',
  'currency',
  'phone_field',
  'email_field',
  'fullname',
]);

// Ссылочные типы полей (хранят числовой ID записи/пользователя)
export const SET_FIELD_REF_TYPES: ReadonlySet<string> = new Set([
  'directory',
  'contact',
  'employee',
  'task',
  'project',
]);

export function isSettableField(field: FieldMeta): boolean {
  return !field.type || !SET_FIELD_UNSUPPORTED_TYPES.has(field.type);
}

export function fieldListOptions(field: FieldMeta | undefined): string[] {
  const raw = field?.options?.values;
  return Array.isArray(raw) ? raw.map(String) : [];
}

export function defaultValueForFieldType(type: string | undefined): unknown {
  if (type === 'checkbox') return true;
  if (type === 'multilist') return [];
  return '';
}

export function readCheckboxValue(raw: unknown): 'true' | 'false' | '' {
  if (raw === true) return 'true';
  if (raw === false) return 'false';
  if (typeof raw === 'string') {
    const trimmed = raw.trim().toLowerCase();
    if (trimmed === 'true' || trimmed === '1' || trimmed === 'yes' || trimmed === 'да') return 'true';
    if (trimmed === 'false' || trimmed === '0' || trimmed === 'no' || trimmed === 'нет') return 'false';
  }
  return '';
}

export function readMultilistValue(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map(String);
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return parsed.map(String);
      } catch {
        // не JSON — разбираем через запятую/перенос строки
      }
    }
    return trimmed.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
  }
  return [];
}

export function parseReferenceFieldInput(raw: string): number | string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^\d+$/.test(trimmed)) {
    const id = Number(trimmed);
    if (Number.isSafeInteger(id) && id > 0) return id;
  }
  return raw;
}

export function parseNumberFieldInput(raw: string): number | string {
  if (/^-?(?:0|[1-9]\d*)(?:\.\d*[1-9])?$/.test(raw)) {
    const n = Number(raw);
    if (Number.isFinite(n)) return n;
  }
  return raw;
}

// --- справочники (RU-метки + иконки) ---

export interface TriggerTypeMeta {
  value: WfTriggerType;
  label: string;
  hint: string;
  icon: Component;
}

export const TRIGGER_TYPES: readonly TriggerTypeMeta[] = [
  {
    value: 'record_event',
    label: i18n('Событие записи'),
    hint: i18n('Срабатывает при создании, изменении, смене статуса/поля, входящем сообщении или SLA.'),
    icon: Zap,
  },
  {
    value: 'manual',
    label: i18n('Вручную'),
    hint: i18n('Запускается по кнопке в карточке записи или «Запустить вручную».'),
    icon: MousePointerClick,
  },
  {
    value: 'schedule',
    label: i18n('По расписанию'),
    hint: i18n('Срабатывает по cron-расписанию.'),
    icon: CalendarClock,
  },
] as const;

export interface EventMeta {
  value: WfEvent;
  label: string;
}

export const EVENTS: readonly EventMeta[] = [
  { value: 'created', label: i18n('Запись создана') },
  { value: 'updated', label: i18n('Запись изменена') },
  { value: 'status_changed', label: i18n('Сменился статус') },
  { value: 'field_changed', label: i18n('Изменено поле') },
  { value: 'message_received', label: i18n('Входящее сообщение (канал)') },
  { value: 'sla_breached', label: i18n('Нарушен срок SLA') },
] as const;

export interface StepTypeMeta {
  value: WfStepType;
  label: string;
  hint: string;
  icon: Component;
}

export const STEP_TYPES: readonly StepTypeMeta[] = [
  {
    value: 'set_status',
    label: i18n('Сменить статус'),
    hint: i18n('Назначает записи указанный статус.'),
    icon: CheckCircle2,
  },
  {
    value: 'set_field',
    label: i18n('Задать поле'),
    hint: i18n('Устанавливает значение выбранного поля карточки записи.'),
    icon: PenLine,
  },
  {
    value: 'add_comment',
    label: i18n('Добавить комментарий'),
    hint: i18n('Добавляет комментарий в ленту записи.'),
    icon: MessageSquarePlus,
  },
  {
    value: 'create_record',
    label: i18n('Создать запись'),
    hint: i18n('Создаёт новую запись выбранного типа (можно как подзадачу текущей).'),
    icon: FilePlus2,
  },
  {
    value: 'http_request',
    label: i18n('HTTP-запрос'),
    hint: i18n('Отправляет HTTP-запрос на внешний URL.'),
    icon: Globe,
  },
  {
    value: 'ai_agent',
    label: i18n('ИИ-агент'),
    hint: i18n('Запускает ИИ-агента с заданным промптом.'),
    icon: Bot,
  },
  {
    value: 'ai_draft_comment',
    label: i18n('ИИ: черновик ответа'),
    hint: i18n('Генерирует черновик ответа клиенту и добавляет его комментарием в запись.'),
    icon: Sparkles,
  },
  {
    value: 'channel_reply',
    label: i18n('Ответить в канал'),
    hint: i18n('Отправляет ответ клиенту в исходный канал обращения (Telegram, WhatsApp, MAX).'),
    icon: Send,
  },
  {
    value: 'if',
    label: i18n('Условие (ветвление)'),
    hint: i18n('Выполняет вложенные шаги, если условие истинно.'),
    icon: GitBranch,
  },
] as const;

// операторы простого условия для шага if
export interface IfOperatorMeta {
  value: string;
  label: string;
}

export const IF_OPERATORS: readonly IfOperatorMeta[] = [
  { value: 'eq', label: i18n('равно') },
  { value: 'neq', label: i18n('не равно') },
  { value: 'contains', label: i18n('содержит') },
  { value: 'empty', label: i18n('пусто') },
  { value: 'notEmpty', label: i18n('не пусто') },
  { value: 'gt', label: i18n('больше') },
  { value: 'lt', label: i18n('меньше') },
] as const;

// операторы условия, которым не нужно значение
export const IF_VALUELESS_OPERATORS: ReadonlySet<string> = new Set(['empty', 'notEmpty']);

export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

// --- утилиты меток ---

export function triggerTypeMeta(type: WfTriggerType): TriggerTypeMeta | undefined {
  const m = TRIGGER_TYPES.find((item) => item.value === type);
  return m ? { ...m, label: tr(m.label), hint: tr(m.hint) } : undefined;
}

export function stepTypeMeta(type: WfStepType): StepTypeMeta | undefined {
  const m = STEP_TYPES.find((s) => s.value === type);
  return m ? { ...m, label: tr(m.label), hint: tr(m.hint) } : undefined;
}

export function eventLabel(value: WfEvent | null | undefined): string {
  if (!value) return '';
  const raw = EVENTS.find((e) => e.value === value)?.label;
  return raw ? tr(raw) : value;
}

export function triggerSummary(trigger: WfTrigger): string {
  const base = triggerTypeMeta(trigger.type)?.label ?? trigger.type;
  if (trigger.type === 'record_event') {
    const ev = eventLabel(trigger.event);
    const type = trigger.objectTypeKey ? trigger.objectTypeKey : tr('любой тип');
    return ev ? `${base}: ${ev} · ${type}` : `${base}: ${type}`;
  }
  if (trigger.type === 'schedule') {
    return trigger.cron ? `${base}: ${trigger.cron}` : base;
  }
  return base;
}

// --- генерация id (crypto.randomUUID с безопасным фолбэком) ---

export function generateStepId(): string {
  const c: Crypto | undefined =
    typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (c && typeof c.randomUUID === 'function') {
    return c.randomUUID();
  }
  // фолбэк: достаточно уникальный id для клиентских ключей
  const rand = Math.random().toString(36).slice(2, 10);
  return `step-${Date.now().toString(36)}-${rand}`;
}

// --- фабрики пустых сущностей (иммутабельность: всегда новый объект) ---

export function emptyTrigger(): WfTrigger {
  return { type: 'record_event', objectTypeKey: null, event: 'created', cron: null };
}

export function defaultConfigFor(type: WfStepType): Record<string, unknown> {
  switch (type) {
    case 'set_status':
      return { statusKey: '' };
    case 'set_field':
      return { fieldKey: '', value: '' };
    case 'add_comment':
      return { text: '' };
    case 'create_record':
      return { objectTypeKey: '', title: '', parentFromTrigger: false };
    case 'http_request':
      return { url: '', method: 'POST', bodyTemplate: '' };
    case 'ai_agent':
      return { agentId: '', prompt: '' };
    case 'ai_draft_comment':
      return { prompt: '' };
    case 'channel_reply':
      return { text: '', useLastAiDraft: false };
    case 'if':
      return { conditions: { logic: 'AND', items: [{ field: '', op: 'eq', value: '' }] } };
    default:
      return {};
  }
}

export function newStep(type: WfStepType = 'set_status'): WfStep {
  const base: WfStep = { id: generateStepId(), type, config: defaultConfigFor(type) };
  if (type === 'if') {
    return { ...base, then: [] };
  }
  return base;
}

// безопасное чтение строкового поля config
export function configStr(config: Record<string, unknown>, key: string): string {
  const v = config[key];
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return v.map(String).join(', ');
  if (v == null) return '';
  return String(v);
}

// безопасное чтение булева поля config
export function configBool(config: Record<string, unknown>, key: string): boolean {
  return config[key] === true;
}

// извлечь нормализованные условия шага if (поддерживает и новый config.conditions, и прежний плоский формат)
export function readIfConditions(config: Record<string, unknown>): IfConditions {
  const raw = config.conditions;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const r = raw as Record<string, unknown>;
    const logic: 'AND' | 'OR' = r.logic === 'OR' ? 'OR' : 'AND';
    const rawItems = Array.isArray(r.items) ? r.items : [];
    const items: IfConditionItem[] = rawItems
      .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
      .map((x) => ({
        field: typeof x.field === 'string' ? x.field : '',
        op: typeof x.op === 'string' && x.op ? x.op : 'eq',
        value: typeof x.value === 'string' ? x.value : x.value == null ? '' : String(x.value),
      }));
    return { logic, items: items.length ? items : [{ field: '', op: 'eq', value: '' }] };
  }
  return {
    logic: 'AND',
    items: [
      {
        field: configStr(config, 'field'),
        op: configStr(config, 'op') || 'eq',
        value: configStr(config, 'value'),
      },
    ],
  };
}

// --- клиентская валидация шагов перед сохранением ---

export interface StepValidationResult {
  /** Ошибки по id каждого шага (включая вложенные шаги веток if). */
  byStepId: Record<string, string[]>;
  /** Человекочитаемый список проблем с номерами шагов для баннера и тоста. */
  messages: string[];
}

function parseAssigneeIds(raw: unknown): { count: number; valid: boolean } {
  const parts = Array.isArray(raw)
    ? raw.map((x) => String(x).trim()).filter(Boolean)
    : typeof raw === 'string'
      ? raw.split(',').map((x) => x.trim()).filter(Boolean)
      : [];
  const valid = parts.every((part) => {
    const n = Number(part);
    return Number.isSafeInteger(n) && n > 0;
  });
  return { count: parts.length, valid };
}

/** Проверка обязательных полей одного шага до отправки сценария на сервер. */
export function validateStep(step: WfStep): string[] {
  const errors: string[] = [];
  const cfg = step.config ?? {};
  const stepType = step.type as string;

  switch (stepType) {
    case 'set_status': {
      if (!configStr(cfg, 'statusKey').trim()) {
        errors.push(tr('Укажите новый статус'));
      }
      break;
    }
    case 'set_field': {
      const fieldKey = (configStr(cfg, 'fieldKey') || configStr(cfg, 'field')).trim();
      if (!fieldKey) {
        errors.push(tr('Укажите поле для изменения'));
      }
      break;
    }
    case 'add_comment': {
      if (!configStr(cfg, 'text').trim()) {
        errors.push(tr('Введите текст комментария'));
      }
      break;
    }
    case 'create_record': {
      const objectTypeKey = configStr(cfg, 'objectTypeKey').trim();
      if (!objectTypeKey) {
        errors.push(tr('Выберите тип объекта'));
      }
      if (!configStr(cfg, 'title').trim()) {
        errors.push(tr('Укажите заголовок новой записи'));
      }
      if (objectTypeKey === 'task') {
        const assignees = parseAssigneeIds(cfg.assigneeIds);
        if (assignees.count === 0 || !assignees.valid) {
          errors.push(tr('Для задачи укажите ID исполнителей (положительные целые числа)'));
        }
        const dueAt = configStr(cfg, 'dueAt').trim();
        if (!dueAt || Number.isNaN(Date.parse(dueAt))) {
          errors.push(tr('Для задачи укажите срок выполнения'));
        }
      }
      break;
    }
    case 'http_request': {
      const url = configStr(cfg, 'url').trim();
      if (!url) {
        errors.push(tr('Укажите URL для HTTP-запроса'));
      } else {
        try {
          const parsed = new URL(url);
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            errors.push(tr('URL должен начинаться с http:// или https://'));
          }
        } catch {
          errors.push(tr('Укажите корректный URL (http:// или https://)'));
        }
      }
      break;
    }
    case 'ai_agent': {
      if (!configStr(cfg, 'prompt').trim()) {
        errors.push(tr('Введите промпт для ИИ-агента'));
      }
      break;
    }
    case 'if': {
      const conds = readIfConditions(cfg);
      conds.items.forEach((item, idx) => {
        if (!item.field.trim()) {
          errors.push(conds.items.length > 1 ? tr('Условие #{v0}: укажите поле', { v0: idx + 1 }) : tr('Укажите поле в условии'));
        }
      });
      break;
    }
    case 'notify': {
      if (!configStr(cfg, 'text').trim()) {
        errors.push(tr('Введите текст уведомления'));
      }
      break;
    }
    case 'send_email': {
      if (!configStr(cfg, 'subject').trim()) {
        errors.push(tr('Укажите тему письма'));
      }
      if (!configStr(cfg, 'text').trim()) {
        errors.push(tr('Введите текст письма'));
      }
      break;
    }
    default:
      break;
  }

  return errors;
}

/** Рекурсивная валидация дерева шагов (включая вложенные ветки `if.then`). */
export function validateWorkflowSteps(steps: readonly WfStep[], prefix = ''): StepValidationResult {
  const byStepId: Record<string, string[]> = {};
  const messages: string[] = [];

  steps.forEach((step, idx) => {
    const labelPath = prefix ? `${prefix}.${idx + 1}` : `${idx + 1}`;
    const typeLabel = stepTypeMeta(step.type)?.label ?? step.type;
    const stepErrors = validateStep(step);
    if (stepErrors.length) {
      byStepId[step.id] = stepErrors;
      for (const err of stepErrors) {
        messages.push(tr('Шаг #{v0} ({v1}): {v2}', { v0: labelPath, v1: typeLabel, v2: err }));
      }
    }
    if (step.type === 'if' && step.then?.length) {
      const nested = validateWorkflowSteps(step.then, labelPath);
      Object.assign(byStepId, nested.byStepId);
      messages.push(...nested.messages);
    }
  });

  return { byStepId, messages };
}
