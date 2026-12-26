import { z } from 'zod';
import { i18n, t, type Locale } from './i18n/core.js';

/**
 * Причины отклонения задачи в «Разборе» (GitLab #381) — один перечень для сервера
 * и экранов. Порядок — порядок показа в окне: слева направо, сверху вниз.
 *
 * resolution — к какому из четырёх итогов закрытия сводится причина. Те же ключи
 * перечислены в CHECK миграции 0340: новую причину добавляют в обоих местах.
 */
export const REJECT_REASONS = [
  { key: 'done', label: i18n('Уже сделано'), resolution: 'done' },
  { key: 'not_reproduced', label: i18n('Не воспроизводится'), resolution: 'cannot_reproduce' },
  { key: 'duplicate', label: i18n('Дубль другой задачи'), resolution: 'duplicate' },
  { key: 'wont_do', label: i18n('Не будем делать'), resolution: 'wont_do' },
  { key: 'by_design', label: i18n('Не баг — так задумано'), resolution: 'wont_do' },
  { key: 'no_data', label: i18n('Мало данных'), resolution: 'cannot_reproduce' },
] as const;

export type RejectReason = (typeof REJECT_REASONS)[number];
export type RejectReasonKey = RejectReason['key'];

export const rejectReasonKeySchema = z.enum(
  REJECT_REASONS.map((r) => r.key) as [RejectReasonKey, ...RejectReasonKey[]],
  { error: `Укажите причину отклонения: ${REJECT_REASONS.map((r) => r.label).join(', ')}` },
);

export function rejectReasonByKey(key: string | null | undefined): RejectReason | null {
  return REJECT_REASONS.find((r) => r.key === key) ?? null;
}

/** Локализованная подпись причины отклонения для интерфейса. */
export function rejectReasonLabel(reasonOrKey: RejectReason | RejectReasonKey, locale?: Locale): string {
  const reason = typeof reasonOrKey === 'string' ? rejectReasonByKey(reasonOrKey) : reasonOrKey;
  return reason ? t(reason.label, undefined, locale) : String(reasonOrKey);
}

/** Локализованная строка причины отклонения с пояснением для показа в UI. */
export function formatRejectReason(reason: RejectReason, note?: string | null, locale?: Locale): string {
  const label = t(reason.label, undefined, locale);
  const trimmed = (note ?? '').trim();
  return trimmed ? `${label}: ${trimmed}` : label;
}

/** Причина одной строкой: «Уже сделано: см. выпуск». Так она лежит в базе и в истории задачи. */
export function rejectReasonText(reason: RejectReason, note?: string | null): string {
  const trimmed = (note ?? '').trim();
  return trimmed ? `${reason.label}: ${trimmed}` : reason.label;
}

/** Обратно из строки: причина и пояснение. Прежние отклонения хранят только текст. */
export function splitRejectReason(text: string | null | undefined): { reason: RejectReason | null; note: string } {
  const raw = (text ?? '').trim();
  const reason = REJECT_REASONS.find((r) => raw === r.label || raw.startsWith(`${r.label}:`)) ?? null;
  return { reason, note: reason ? raw.slice(reason.label.length + 1).trim() : raw };
}
