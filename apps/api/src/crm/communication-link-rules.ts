/**
 * Правило привязки общения к договору или сделке (GitLab #292) — без базы.
 *
 * Одно для всех каналов. Письмо, продолжающее уже привязанную ветку, идёт туда
 * же. Иначе смотрим кандидатов контакта: действующие договоры и открытые сделки
 * его контрагента. Один — привязываем; несколько — «уточнить», выбирает человек;
 * ни одного — привязывать некуда, пометки нет (иначе «уточнить» стояло бы на
 * каждом письме клиента без договора и перестало бы что-то значить).
 */
export type LinkState = 'linked' | 'unclear';
export type LinkRule = 'auto' | 'thread' | 'manual';
export interface LinkDecision { state: LinkState; recordId: number | null; rule: LinkRule }

export function decideLink(threadRecordIds: readonly number[], candidateIds: readonly number[]): LinkDecision | null {
  const thread = [...new Set(threadRecordIds)];
  // Ветку ведём туда, куда она уже привязана. Оставаться кандидатом запись не
  // обязана: договор мог закрыться, а переписка по нему продолжается.
  if (thread.length === 1) return { state: 'linked', recordId: thread[0]!, rule: 'thread' };
  if (thread.length > 1) return { state: 'unclear', recordId: null, rule: 'thread' };
  const candidates = [...new Set(candidateIds)];
  if (candidates.length === 1) return { state: 'linked', recordId: candidates[0]!, rule: 'auto' };
  if (candidates.length > 1) return { state: 'unclear', recordId: null, rule: 'auto' };
  return null;
}

/** К чему можно привязать общение. */
export const LINK_TARGET_TYPES = ['contract', 'deal'] as const;
export function isLinkTargetType(key: string | null | undefined): boolean {
  return key != null && (LINK_TARGET_TYPES as readonly string[]).includes(key);
}

/** Ручной выбор правилом не перекрывается: человек уже решил. */
export function mayAutoRelink(existing: { rule: LinkRule; state: LinkState } | null): boolean {
  return existing == null;
}
