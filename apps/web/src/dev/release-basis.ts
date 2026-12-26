/**
 * Основание для «Готово» и предупреждение перед ним (GitLab #384).
 *
 * Доехал ли код задачи до последнего этапа схемы выкладки, решает сервер
 * (dev/release-state.ts) — здесь только слова. Нет схемы или кода — сервер
 * отдаёт null, и ни строки, ни вопроса нет: задача закрывается как раньше.
 */
import type { RecordGit, ReleaseState } from '../api';
import { BLOCKED_BULK_LIMIT } from './board-cards';
import { taskKey } from './board-git';

/** «Код на проде с 13.12.2026, 14:05»; null — закрывать рано или нечего. */
export function releaseBasis(release: ReleaseState | null | undefined, when: (iso: string | null) => string): string | null {
  if (!release?.ready) return null;
  return `Код ${release.kind === 'prod' ? 'на проде' : `на этапе «${release.stage}»`} с ${when(release.since)}`;
}

/** Код есть, но до последнего этапа не доехал: предупредить перед «Готово». */
export function earlyCloseWarning(release: ReleaseState | null | undefined): string | null {
  if (!release || release.live) return null;
  const goal = release.kind === 'prod' ? 'на проде' : `на этапе «${release.stage}»`;
  return `Код задачи ещё не ${goal}: ${release.reached ? `дошёл до этапа «${release.reached}»` : 'пока никуда не выложен'}.`;
}

/** Предупреждение для одной задачи. Не прочиталось — не мешаем: след в ленте сервер оставит и так. */
export async function loadEarlyCloseWarning(id: number, load: (id: number) => Promise<RecordGit>): Promise<string | null> {
  try {
    return earlyCloseWarning((await load(id)).release);
  } catch {
    return null;
  }
}

export const EARLY_CLOSE_BULK_HELP = {
  effect: 'Выбранные задачи перейдут в завершающий статус, в ленте тех, чей код ещё не выложен, останется отметка.',
  scope: 'Все выбранные задачи, а не только те, чей код ещё не выложен.',
  undo: 'Статус каждой задачи возвращается вручную.',
};

/** Выбранные задачи, чей код ещё не на последнем этапе; большой выбор не проверяем — как и блокеры. */
export async function findEarlyCloses(ids: readonly number[], load: (id: number) => Promise<RecordGit>): Promise<number[]> {
  if (ids.length > BLOCKED_BULK_LIMIT) return [];
  const warnings = await Promise.all(ids.map((id) => loadEarlyCloseWarning(id, load)));
  return ids.filter((_, i) => warnings[i] != null);
}

export function earlyCloseBulkQuestion(ids: readonly number[]): string {
  const list = ids.map((id) => taskKey(id)).join(', ');
  return `${ids.length === 1 ? `Код задачи ${list} ещё не выложен до конца.` : `Код задач ${list} ещё не выложен до конца.`}\n\nВсё равно завершить выбранное?`;
}
