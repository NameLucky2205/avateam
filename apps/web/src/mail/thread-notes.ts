/**
 * Заметки команды в переписке (GitLab #178) — логика без сети: ключ ветки и
 * место заметки среди писем.
 */
import type { MailMessageDetail, MailThreadNote } from '../api';

/** Ключ ветки, каким его понимает сервер: thread_id письма или «single:<id>». */
export function threadKeyOf(messages: ReadonlyArray<Pick<MailMessageDetail, 'id' | 'threadId'>>): string | null {
  const first = messages[0];
  if (!first) return null;
  return first.threadId ?? `single:${first.id}`;
}

/**
 * Куда встают заметки: после последнего письма, пришедшего не позже заметки.
 * Ключ 0 — заметки раньше первого письма (показываются над перепиской).
 */
export function notesByMessage(
  messages: ReadonlyArray<Pick<MailMessageDetail, 'id' | 'date'>>, notes: readonly MailThreadNote[],
): ReadonlyMap<number, MailThreadNote[]> {
  const placed = new Map<number, MailThreadNote[]>();
  for (const note of notes) {
    const at = new Date(note.createdAt).getTime();
    const after = [...messages].reverse().find((m) => new Date(m.date).getTime() <= at);
    const key = after?.id ?? 0;
    placed.set(key, [...(placed.get(key) ?? []), note]);
  }
  return placed;
}
