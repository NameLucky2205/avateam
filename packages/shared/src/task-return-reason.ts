import { z } from 'zod';

/** Канонические причины возврата задачи с проверки или из закрытых (GitLab #404). */
export const TASK_RETURN_REASONS = [
  { key: 'not_working', label: 'Не работает', requiresNote: false },
  { key: 'wrong_result', label: 'Сделано не то', requiresNote: false },
  { key: 'off_mockup', label: 'Не по макету', requiresNote: false },
  { key: 'no_tests', label: 'Нет тестов', requiresNote: false },
  { key: 'other', label: 'Другое', requiresNote: true },
] as const;

export type TaskReturnReason = (typeof TASK_RETURN_REASONS)[number]['key'];

export const TASK_RETURN_REASON_KEYS: readonly TaskReturnReason[] = TASK_RETURN_REASONS.map((r) => r.key);

export const RETURN_REASON_REQUIRED_CODE = 'return_reason_required';
export const MAX_RETURN_NOTE_LEN = 1000;

export const taskReturnReasonSchema = z.enum([
  'not_working',
  'wrong_result',
  'off_mockup',
  'no_tests',
  'other',
]);

export function isTaskReturnReason(value: unknown): value is TaskReturnReason {
  return typeof value === 'string' && TASK_RETURN_REASON_KEYS.includes(value as TaskReturnReason);
}

export function taskReturnReasonLabel(reason: TaskReturnReason): string {
  return TASK_RETURN_REASONS.find((r) => r.key === reason)!.label;
}

export function returnReasonRequiresNote(reason: TaskReturnReason): boolean {
  return TASK_RETURN_REASONS.find((r) => r.key === reason)?.requiresNote === true;
}

/** Собрать человекочитаемый текст причины возврата для карточки, ленты и уведомления. */
export function formatReturnReason(reason: TaskReturnReason, note?: string | null): string {
  const label = taskReturnReasonLabel(reason);
  const cleanNote = typeof note === 'string' ? note.trim() : '';
  return cleanNote ? `${label}: ${cleanNote}` : label;
}
