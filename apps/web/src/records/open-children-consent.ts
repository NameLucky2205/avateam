import { i18n, t } from '@/i18n';
/*
 * Сервер не закрывает запись с открытыми подзадачами без согласия (жучок
 * №226): переход в завершающий статус отвечает 409 с кодом open_children и
 * текстом, сколько и каких подзадач открыто. Здесь — общий для доски, панели
 * задачи и кнопок процесса вопрос «закрыть вместе с подзадачами / отменить»
 * и повтор с флагом closeChildren.
 */

/** Отказ сервера: у записи открытые подзадачи (409, code open_children). */
export function isOpenChildrenConflict(e: unknown): boolean {
  return (e as { code?: unknown } | null)?.code === 'open_children';
}

/** Пояснение к вопросу: результат, область, отмена (action-help.md). */
export const CLOSE_WITH_CHILDREN_HELP = {
  effect: i18n('Открытые подзадачи перейдут в завершающий статус, затем закроется эта задача.'),
  scope: i18n('Эта задача и её незавершённые подзадачи.'),
  undo: i18n('Статус каждой подзадачи возвращается вручную в её карточке.'),
} as const;

/**
 * Выполнить действие; если сервер отказал из-за открытых подзадач — спросить
 * и повторить с согласием. undefined — человек отказался, ничего не изменено.
 */
export async function withOpenChildrenConsent<T>(
  run: (closeChildren?: boolean) => Promise<T>,
  ask: (message: string) => boolean | Promise<boolean>,
): Promise<T | undefined> {
  try {
    return await run();
  } catch (e) {
    if (!isOpenChildrenConflict(e)) throw e;
    const message = e instanceof Error ? e.message : t('У задачи есть незавершённые подзадачи.');
    if (!(await ask(t('{v0}\n\nЗакрыть задачу вместе с подзадачами?', { v0: message })))) return undefined;
    return await run(true);
  }
}
