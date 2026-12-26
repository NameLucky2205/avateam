// Куда встаёт выделение, когда открытая переписка уходит из списка (архив,
// корзина, перенос в папку).
//
// Оставлять читалку пустой нельзя: разбирая почту сверху вниз, человек ждёт, что
// на освободившееся место встанет следующее письмо и работу можно продолжать не
// целясь мышью в список.

import type { MailThread } from '../api';

/**
 * Что выделить после ухода переписки из списка.
 *
 * Берём соседа СНИЗУ — письмо, занявшее освободившуюся строку. Если ушла
 * последняя, берём соседа сверху. Если список опустел — null (читалку закрыть).
 *
 * @param before список ДО действия (по нему считается позиция ушедшей переписки)
 * @param removedId переписка, над которой выполнили действие
 * @param after    список ПОСЛЕ перезагрузки
 */
export function pickAfterRemoval(
  before: readonly MailThread[], removedId: string, after: readonly MailThread[],
): string | null {
  const index = before.findIndex((t) => t.threadId === removedId);
  if (index < 0) return null;
  if (after.length === 0) return null;

  // Переписка осталась в списке — значит, из этой папки она никуда не делась
  // (например, архивировали, уже находясь в архиве). Выделение не двигаем.
  if (after.some((t) => t.threadId === removedId)) return removedId;

  const target = after[Math.min(index, after.length - 1)];
  return target ? target.threadId : null;
}
