/**
 * Расчёт дедлайна, риска и стилей бейджа SLA по серьёзности задачи (GitLab #333).
 *
 * Правила владельца (#330, #333):
 *  - P0 → 24 рабочих часа (1 рабочий день Пн–Пт; при создании в Сб/Вс старт с Пн 00:00 → Вт 00:00);
 *  - P1 → 1 рабочая неделя (5 рабочих дней Пн–Пт);
 *  - P2 / P3 → без SLA (null).
 */
import { isValidTimezone, zonedParts, zonedTimeToInstant } from '@avateam/shared';
import { t, intlLocale } from '@/i18n';

export const DEFAULT_SLA_TIMEZONE = 'UTC';

const HOUR_MS = 60 * 60 * 1000;
export const P0_RISK_THRESHOLD_MS = 6 * HOUR_MS;
export const P1_RISK_THRESHOLD_MS = 24 * HOUR_MS;

export type SeverityLevel = 'P0' | 'P1' | 'P2' | 'P3';
export type SlaSeverity = 'P0' | 'P1';
export type SeveritySlaRiskLevel = 'none' | 'low' | 'high' | 'breached' | 'met';

export interface SeveritySlaRiskInput {
  severity?: unknown;
  deadlineAt?: string | null;
  createdAt?: string | null;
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

function resolveSlaTimeZone(timeZone?: string): string {
  if (typeof timeZone === 'string' && timeZone.trim() && isValidTimezone(timeZone.trim())) {
    return timeZone.trim();
  }
  return DEFAULT_SLA_TIMEZONE;
}

function parseTimestamp(value: string | null | undefined): number {
  if (typeof value === 'string' && value.trim()) return Date.parse(value);
  return Number.NaN;
}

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
    cursor = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + 2));
    hour = 0;
    minute = 0;
    second = 0;
    ms = 0;
  } else if (dow === 0) {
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

export function evaluateSeveritySlaRisk(input: SeveritySlaRiskInput): SeveritySlaRiskResult {
  const outcome = typeof input.slaOutcome === 'string' ? input.slaOutcome.trim().toLowerCase() : null;

  if (outcome === 'met') {
    return { level: 'met', label: t('SLA: успел'), remainingMs: null };
  }
  if (outcome === 'breached') {
    return { level: 'breached', label: t('SLA: не успел'), remainingMs: null };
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
    return { level: 'breached', label: t('SLA нарушен'), remainingMs };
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
    return { level: 'high', label: t('SLA риск'), remainingMs };
  }
  return { level: 'low', label: t('SLA в норме'), remainingMs };
}

export function slaRiskBadgeClass(level: SeveritySlaRiskLevel): string {
  switch (level) {
    case 'low':
    case 'met':
      return 'border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-fg)]';
    case 'high':
      return 'border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-fg)]';
    case 'breached':
      return 'border-status-danger-border bg-status-danger-bg text-status-danger-fg';
    default:
      return '';
  }
}

export function slaRiskTooltip(
  result: SeveritySlaRiskResult,
  severity?: unknown,
  deadlineAt?: string | null,
): string {
  if (result.level === 'none') return '';
  const sev = normalizeSeverity(severity);
  const parts: string[] = [sev ? `${result.label} (${sev})` : result.label];
  if (result.remainingMs != null) {
    const absHours = Math.round(Math.abs(result.remainingMs) / HOUR_MS);
    if (result.remainingMs < 0) {
      parts.push(absHours > 0 ? t('просрочено ~{v0} ч', { v0: absHours }) : t('просрочено меньше 1 ч'));
    } else if (absHours >= 24) {
      const days = Math.round(absHours / 24);
      parts.push(t('осталось ~{v0} дн.', { v0: days }));
    } else if (absHours > 0) {
      parts.push(t('осталось ~{v0} ч', { v0: absHours }));
    } else {
      parts.push(t('осталось меньше 1 ч'));
    }
  }
  if (deadlineAt) {
    const d = new Date(deadlineAt);
    if (Number.isFinite(d.getTime())) {
      parts.push(t('до {v0}', { v0: d.toLocaleString(intlLocale(), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) }));
    }
  }
  return parts.join(' · ');
}
