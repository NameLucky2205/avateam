/**
 * Чистый расчёт дедлайна и риска SLA по серьёзности задачи разработки (GitLab #333).
 *
 * Правила владельца (#330, #333):
 *  - P0 → 24 рабочих часа (1 рабочий день Пн–Пт; при создании в Сб/Вс старт с Пн 00:00 → Вт 00:00);
 *  - P1 → 1 рабочая неделя (5 рабочих дней Пн–Пт);
 *  - P2 / P3 → без SLA (null).
 */
import { isUnsetTimezone, isValidTimezone, zonedParts, zonedTimeToInstant } from '@avateam/shared';

export const DEFAULT_SLA_TIMEZONE = (process.env.DEFAULT_SLA_TIMEZONE || '').trim() || 'UTC';

const HOUR_MS = 60 * 60 * 1000;
export const SLA_WARNING_WINDOW_MS = 24 * HOUR_MS;
export const P0_RISK_THRESHOLD_MS = 6 * HOUR_MS;
export const P1_RISK_THRESHOLD_MS = 24 * HOUR_MS;

export type SeverityLevel = 'P0' | 'P1' | 'P2' | 'P3';
export type SlaSeverity = 'P0' | 'P1';
export type SeveritySlaOutcome = 'met' | 'breached';
export type SeveritySlaRiskLevel = 'none' | 'low' | 'high' | 'breached' | 'met';

export interface SeveritySlaRiskInput {
  severity?: unknown;
  deadlineAt?: string | Date | null;
  createdAt?: string | Date | null;
  isClosed?: boolean;
  slaOutcome?: string | null;
  now?: Date;
}

export interface SeveritySlaRiskResult {
  level: SeveritySlaRiskLevel;
  label: string;
  remainingMs: number | null;
}

export function normalizeSeverity(severity: unknown): SeverityLevel | null {
  if (typeof severity !== 'string') return null;
  const upper = severity.trim().toUpperCase();
  if (upper === 'P0' || upper === 'P1' || upper === 'P2' || upper === 'P3') return upper;
  return null;
}

export function normalizeSlaSeverity(severity: unknown): SlaSeverity | null {
  const norm = normalizeSeverity(severity);
  return norm === 'P0' || norm === 'P1' ? norm : null;
}

export function resolveSlaTimeZone(timeZone?: string | null): string {
  if (typeof timeZone === 'string' && timeZone.trim() && isValidTimezone(timeZone.trim())) {
    return timeZone.trim();
  }
  return DEFAULT_SLA_TIMEZONE;
}

/** Для расчётов на сервере: если пояс организации не задан — DEFAULT_SLA_TIMEZONE. */
export function resolveOrgSlaTimeZone(orgTimeZone?: string | null): string {
  if (typeof orgTimeZone === 'string') {
    const trimmed = orgTimeZone.trim();
    if (trimmed && !isUnsetTimezone(trimmed) && isValidTimezone(trimmed)) {
      return trimmed;
    }
  }
  return DEFAULT_SLA_TIMEZONE;
}

function parseTimestamp(value: string | Date | null | undefined): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'string' && value.trim()) return Date.parse(value);
  return Number.NaN;
}

/**
 * Вычислить срок SLA от fromDate по рабочим дням (Пн–Пт) в указанном часовом поясе.
 * P0 → +1 рабочий день (24 рабочих часа), P1 → +5 рабочих дней, P2/P3 → null.
 * Если задача создана в Сб/Вс, отсчёт начинается с понедельника 00:00 местного времени.
 */
export function computeSeveritySlaDeadline(
  severity: unknown,
  fromDate: Date,
  timeZone?: string,
): Date | null {
  const sev = normalizeSlaSeverity(severity);
  if (!sev) return null;
  if (!(fromDate instanceof Date) || !Number.isFinite(fromDate.getTime())) return null;

  const businessDays = sev === 'P0' ? 1 : 5;
  const tz = resolveSlaTimeZone(timeZone);
  const parts = zonedParts(fromDate, tz);
  let hour = parts.hour;
  let minute = parts.minute;
  let second = parts.second;
  let ms = fromDate.getMilliseconds();

  let cursor = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
  const dow = cursor.getUTCDay();
  if (dow === 6) {
    // Суббота → старт с понедельника 00:00
    cursor = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + 2));
    hour = 0;
    minute = 0;
    second = 0;
    ms = 0;
  } else if (dow === 0) {
    // Воскресенье → старт с понедельника 00:00
    cursor = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + 1));
    hour = 0;
    minute = 0;
    second = 0;
    ms = 0;
  }

  let added = 0;
  while (added < businessDays) {
    cursor = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth(), cursor.getUTCDate() + 1));
    const wd = cursor.getUTCDay();
    if (wd !== 0 && wd !== 6) {
      added += 1;
    }
  }

  const instant = zonedTimeToInstant(
    tz,
    cursor.getUTCFullYear(),
    cursor.getUTCMonth() + 1,
    cursor.getUTCDate(),
    hour,
    minute,
    second,
  );
  return new Date(instant.getTime() + ms);
}

/** Оценка риска / итога SLA для задачи (открытой или закрытой). */
export function evaluateSeveritySlaRisk(input: SeveritySlaRiskInput): SeveritySlaRiskResult {
  const outcome = typeof input.slaOutcome === 'string' ? input.slaOutcome.trim().toLowerCase() : null;

  if (outcome === 'met') {
    return { level: 'met', label: 'SLA: успел', remainingMs: null };
  }
  if (outcome === 'breached') {
    return { level: 'breached', label: 'SLA: не успел', remainingMs: null };
  }
  if (input.isClosed) {
    return { level: 'none', label: '', remainingMs: null };
  }

  const sev = normalizeSlaSeverity(input.severity);
  if (!sev) {
    return { level: 'none', label: '', remainingMs: null };
  }

  const deadlineMs = parseTimestamp(input.deadlineAt);
  if (!Number.isFinite(deadlineMs)) {
    return { level: 'none', label: '', remainingMs: null };
  }

  const nowMs = (input.now ?? new Date()).getTime();
  const remainingMs = deadlineMs - nowMs;

  if (remainingMs < 0) {
    return { level: 'breached', label: 'SLA нарушен', remainingMs };
  }

  let highThresholdMs = sev === 'P0' ? P0_RISK_THRESHOLD_MS : P1_RISK_THRESHOLD_MS;
  if (sev === 'P0') {
    const createdMs = parseTimestamp(input.createdAt);
    if (Number.isFinite(createdMs) && deadlineMs > createdMs) {
      const windowMs = deadlineMs - createdMs;
      if (windowMs < 24 * HOUR_MS) {
        highThresholdMs = Math.min(highThresholdMs, windowMs * 0.25);
      }
    }
  }

  if (remainingMs <= highThresholdMs) {
    return { level: 'high', label: 'SLA риск', remainingMs };
  }
  return { level: 'low', label: 'SLA в норме', remainingMs };
}

/** Эффективный срок SLA из data.slaDeadlineAt или (для P0/P1) из due_at. */
export function resolveEffectiveSlaDeadline(
  data: Record<string, unknown>,
  dueAt: string | Date | null | undefined,
): Date | null {
  const fromData = parseTimestamp(typeof data.slaDeadlineAt === 'string' ? data.slaDeadlineAt : null);
  if (Number.isFinite(fromData)) return new Date(fromData);

  if (!normalizeSlaSeverity(data.severity)) return null;
  const fromDue = parseTimestamp(dueAt);
  return Number.isFinite(fromDue) ? new Date(fromDue) : null;
}

/** Итог SLA при закрытии задачи (успел / не успел). */
export function evaluateSlaOutcomeOnClose(
  data: Record<string, unknown>,
  dueAt: string | Date | null | undefined,
  now: Date = new Date(),
): { slaOutcome: SeveritySlaOutcome; slaClosedAt: string } | null {
  const deadline = resolveEffectiveSlaDeadline(data, dueAt);
  if (!deadline) return null;
  const slaOutcome: SeveritySlaOutcome = now.getTime() <= deadline.getTime() ? 'met' : 'breached';
  return { slaOutcome, slaClosedAt: now.toISOString() };
}
