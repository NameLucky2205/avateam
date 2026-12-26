// Контракты и расчёт метрик сбоев на проде (GitLab #448).
import { z } from 'zod';
import { i18n, t } from './i18n/core.js';

export const DEV_INCIDENT_SEVERITIES = ['P0', 'P1', 'P2', 'P3'] as const;
export type DevIncidentSeverity = (typeof DEV_INCIDENT_SEVERITIES)[number];

export const DEV_INCIDENT_STATUSES = ['open', 'mitigated', 'resolved'] as const;
export type DevIncidentStatus = (typeof DEV_INCIDENT_STATUSES)[number];

export const DEV_INCIDENT_TASK_KINDS = ['fix', 'postmortem'] as const;
export type DevIncidentTaskKind = (typeof DEV_INCIDENT_TASK_KINDS)[number];

const STATUS_LABELS: Record<DevIncidentStatus, string> = {
  open: i18n('Идёт сбой'),
  mitigated: i18n('Локализован'),
  resolved: i18n('Починен'),
};

export function devIncidentStatusLabel(status: DevIncidentStatus): string {
  return t(STATUS_LABELS[status]);
}

const MIN_YEAR_MS = Date.UTC(1970, 0, 1);
const MAX_YEAR_MS = Date.UTC(2100, 11, 31, 23, 59, 59, 999);

const isoDateTimeSchema = z.string().trim().datetime({ offset: true }).refine(
  (v) => {
    const ms = Date.parse(v);
    return !Number.isNaN(ms) && ms >= MIN_YEAR_MS && ms <= MAX_YEAR_MS;
  },
  'Укажите корректную дату и время в формате ISO (1970–2100)',
);

/** Безопасный положительный ID: исключает boolean-коэрсию и небезопасные целые вроде 1e20. */
const strictPositiveId = z.union([
  z.number().int().positive().safe(),
  z.string().trim().regex(/^[1-9]\d{0,15}$/, 'Ожидается положительный числовой идентификатор')
    .transform((s) => Number(s))
    .refine((n) => Number.isSafeInteger(n) && n > 0, 'Недопустимый идентификатор'),
]);

const optionalPositiveId = strictPositiveId.nullable().optional();

export const createDevIncidentSchema = z.object({
  projectId: strictPositiveId,
  title: z.string().trim().min(1, 'Укажите, что не работало').max(300),
  severity: z.enum(DEV_INCIDENT_SEVERITIES).default('P1'),
  status: z.enum(DEV_INCIDENT_STATUSES).default('open'),
  startedAt: isoDateTimeSchema.optional(),
  resolvedAt: isoDateTimeSchema.nullable().optional(),
  impact: z.string().trim().max(4000).default(''),
  affected: z.string().trim().max(500).default(''),
  rootCause: z.string().trim().max(4000).default(''),
  lesson: z.string().trim().max(4000).default(''),
  deploymentId: optionalPositiveId,
  deployRef: z.string().trim().max(200).default(''),
  fixRecordId: optionalPositiveId,
  postmortemRecordId: optionalPositiveId,
}).strict();

export const updateDevIncidentSchema = z.object({
  title: z.string().trim().min(1, 'Укажите, что не работало').max(300).optional(),
  severity: z.enum(DEV_INCIDENT_SEVERITIES).optional(),
  status: z.enum(DEV_INCIDENT_STATUSES).optional(),
  startedAt: isoDateTimeSchema.optional(),
  resolvedAt: isoDateTimeSchema.nullable().optional(),
  impact: z.string().trim().max(4000).optional(),
  affected: z.string().trim().max(500).optional(),
  rootCause: z.string().trim().max(4000).optional(),
  lesson: z.string().trim().max(4000).optional(),
  deploymentId: optionalPositiveId,
  deployRef: z.string().trim().max(200).optional(),
  fixRecordId: optionalPositiveId,
  postmortemRecordId: optionalPositiveId,
}).strict();

export const spawnDevIncidentTaskSchema = z.object({
  kind: z.enum(DEV_INCIDENT_TASK_KINDS),
  title: z.string().trim().min(1).max(300).optional(),
}).strict();

export type CreateDevIncidentInput = z.infer<typeof createDevIncidentSchema>;
export type UpdateDevIncidentInput = z.infer<typeof updateDevIncidentSchema>;

export interface DevIncidentSummary {
  total: number;
  open: number;
  mitigated: number;
  resolved: number;
  avgMttrMinutes: number | null;
  medianMttrMinutes: number | null;
}

/** Время до починки одного сбоя в минутах (округление до целых); null — если не закрыт или даты некорректны. */
export function incidentDurationMinutes(startedAt: string, resolvedAt: string | null): number | null {
  if (!resolvedAt) return null;
  const start = Date.parse(startedAt);
  const end = Date.parse(resolvedAt);
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return null;
  return Math.round((end - start) / 60_000);
}

/** Сводка сбоев для отчёта: сколько всего, сколько открыто, среднее и медианное время до починки. */
export function summarizeDevIncidents(
  items: ReadonlyArray<{ status: DevIncidentStatus; startedAt: string; resolvedAt: string | null }>,
): DevIncidentSummary {
  let open = 0;
  let mitigated = 0;
  let resolved = 0;
  const durations: number[] = [];

  for (const item of items) {
    if (item.status === 'open') open += 1;
    else if (item.status === 'mitigated') mitigated += 1;
    else resolved += 1;

    if (item.status === 'resolved') {
      const mins = incidentDurationMinutes(item.startedAt, item.resolvedAt);
      if (mins != null) durations.push(mins);
    }
  }

  durations.sort((a, b) => a - b);
  let avgMttrMinutes: number | null = null;
  let medianMttrMinutes: number | null = null;
  if (durations.length > 0) {
    avgMttrMinutes = Math.round(durations.reduce((s, n) => s + n, 0) / durations.length);
    const mid = Math.floor(durations.length / 2);
    medianMttrMinutes = durations.length % 2 === 1
      ? durations[mid]!
      : Math.round((durations[mid - 1]! + durations[mid]!) / 2);
  }

  return {
    total: items.length,
    open,
    mitigated,
    resolved,
    avgMttrMinutes,
    medianMttrMinutes,
  };
}

/** Человеко-читаемое время до починки: «25 мин», «2 ч 15 мин», «1 д 4 ч». */
export function formatMttrMinutes(minutes: number | null): string {
  if (minutes == null || !Number.isFinite(minutes) || minutes < 0) return '—';
  const m = Math.round(minutes);
  if (m < 60) return t('{minutes} мин', { minutes: m });
  const hours = Math.floor(m / 60);
  const remMin = m % 60;
  if (hours < 24) {
    return remMin > 0 ? t('{hours} ч {minutes} мин', { hours, minutes: remMin }) : t('{hours} ч', { hours });
  }
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? t('{days} д {hours} ч', { days, hours: remHours }) : t('{days} д', { days });
}
