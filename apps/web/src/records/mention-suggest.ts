// Подсказки упоминаний для редактора комментария.
//
// Чистая часть: отбор кандидатов и работа со списком клавишами. Всё, что связано
// с редактором и отрисовкой, живёт в компоненте — так эту логику можно проверить
// тестами без браузера.

import type { MentionUser } from './record-detail';

/** Кандидат в подсказке: человек или запись системы. */
export interface MentionCandidate {
  kind: 'user' | 'record';
  id: number;
  /** Что подставится в текст: @login или № записи с названием. */
  label: string;
  /** Пояснение справа: имя человека или тип записи. */
  hint: string;
}

const MAX_ITEMS = 8;

/** Люди по подстроке: сравниваем и логин, и имя — ищут и так, и так. */
export function matchUsers(users: readonly MentionUser[], query: string): MentionCandidate[] {
  const needle = query.trim().toLowerCase();
  const list = needle
    ? users.filter((u) => u.login.toLowerCase().includes(needle) || u.name.toLowerCase().includes(needle))
    : [...users];

  return list.slice(0, MAX_ITEMS).map((u) => ({
    kind: 'user', id: u.id, label: `@${u.login}`, hint: u.name,
  }));
}

/** Записи из ответа поиска. Номер показываем всегда — по нему записи и называют. */
export function toRecordCandidates(
  hits: ReadonlyArray<{ id: number; title: string; objectTypeName: string }>,
): MentionCandidate[] {
  return hits.slice(0, MAX_ITEMS).map((h) => ({
    kind: 'record',
    id: h.id,
    label: `#${h.id} ${h.title}`.trim(),
    hint: h.objectTypeName,
  }));
}

/**
 * Следующий выбранный пункт при движении по списку.
 * Список закольцован: с последнего вниз — снова на первый, это привычнее, чем упор.
 */
export function moveIndex(current: number, delta: number, total: number): number {
  if (total <= 0) return 0;
  return (current + delta + total) % total;
}

/** Разметка упоминания: её же разбирает сервер, поэтому формат один на двоих. */
export function mentionHtml(c: MentionCandidate): string {
  const text = c.label.replace(/[<>&]/g, '');
  return `<span data-mention="${c.kind}" data-id="${c.id}">${text}</span>`;
}
