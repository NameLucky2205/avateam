// Что на самом деле поменялось в условиях дела.
//
// Было (GitLab #125, 19.10.2026): окно «Условия и исполнение» шлёт все свои
// поля разом, а сервер писал в ленту «Изменены условия: этап, комментарий к
// этапу, сумма, валюта, контакт, заметки, условия оплаты, плановый срок, дата
// исполнения» — ключи запроса, а не изменения. Смена одного этапа давала ещё и
// эту запись, а ревизия условий росла, и уже сформированный документ
// помечался «условия с тех пор менялись», хотя не менялось ничего.
// Стало: сравниваем было и стало по каждому полю условий; этап пишет свою
// строку «Этап: A → B» сам (смена статуса), в этот список он не входит.

import type { WorkflowPatch, WorkflowTerms } from '@avateam/shared';

export const TERM_KEYS = ['amount', 'currency', 'contactId', 'notes', 'paymentTerms', 'plannedDueAt', 'actualCompletedAt'] as const;
export type TermKey = (typeof TERM_KEYS)[number];

/** Значение в сравнимом виде: сумма — числом, дата — днём, текст — без пустоты по краям. */
function comparable(key: TermKey, value: unknown): string | number | null {
  if (value === undefined || value === null || value === '') return null;
  if (key === 'amount') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  if (key === 'plannedDueAt' || key === 'actualCompletedAt') return String(value).slice(0, 10);
  if (key === 'contactId') return Number(value);
  const text = String(value).trim();
  return text === '' ? null : text;
}

/** Поля условий, которые патч действительно меняет. Не переданное — не изменено. */
export function changedTermKeys(before: WorkflowTerms, patch: WorkflowPatch): TermKey[] {
  return TERM_KEYS.filter((key) => patch[key] !== undefined && comparable(key, patch[key]) !== comparable(key, before[key]));
}
