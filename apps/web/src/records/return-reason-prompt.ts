/*
 * Возврат чужой задачи с проверки или из закрытых требует указать причину
 * (GitLab #404): сервер отвечает 400 с кодом return_reason_required.
 * Здесь — единый помощник для карточки, доски, канбана и списка задач:
 * перехватить отказ, спросить причину в диалоге и повторить запрос.
 */
import { RETURN_REASON_REQUIRED_CODE, type TaskReturnReason } from '@avateam/shared';

export interface ReturnReasonAnswer {
  returnReason: TaskReturnReason;
  returnNote?: string;
}

/** Отказ сервера: для возврата задачи с проверки нужна причина (400, return_reason_required). */
export function isReturnReasonRequiredError(e: unknown): boolean {
  return (e as { code?: unknown } | null)?.code === RETURN_REASON_REQUIRED_CODE;
}

/**
 * Выполнить действие; если сервер потребовал причину возврата — спросить её
 * и повторить запрос. undefined — пользователь отменил, ничего не изменено.
 */
export async function withReturnReasonPrompt<T>(
  run: (answer?: ReturnReasonAnswer) => Promise<T>,
  ask: () => Promise<ReturnReasonAnswer | null>,
): Promise<T | undefined> {
  try {
    return await run();
  } catch (e) {
    if (!isReturnReasonRequiredError(e)) throw e;
    const answer = await ask();
    if (!answer) return undefined;
    return await run(answer);
  }
}
