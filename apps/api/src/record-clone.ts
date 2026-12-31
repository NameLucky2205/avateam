/**
 * Что копия записи наследует от исходной помимо данных: сроки и исполнителей.
 *
 * Было (жучок №207): «Дублировать» у задачи не создавал копию вовсе — срок и
 * начало не переносились, а правило задач требует срок и исполнителя, и
 * POST /clone отвечал 400 «У задачи должен быть срок». Сделки копировались,
 * потому что у них этого правила нет.
 */

type DateLike = string | Date | null | undefined;

export interface CloneSource {
  objectTypeKey: string;
  startAt?: DateLike;
  dueAt?: DateLike;
  assignees?: readonly { id: number }[] | null;
}

export interface CloneScheduleAndPeople {
  startAt?: string;
  dueAt?: string;
  assigneeIds: number[];
}

/**
 * Когда копируют: «сейчас» и конец сегодняшнего дня в поясе того, кто копирует.
 * Без него срок переносится как есть — так ведут себя старые вызовы и тесты.
 */
export interface CloneMoment {
  now: Date;
  endOfToday: Date;
}

function isoOrUndefined(value: DateLike): string | undefined {
  if (value == null || value === '') return undefined;
  return value instanceof Date ? value.toISOString() : value;
}

/**
 * Срок и начало копии.
 *
 * Было (GitLab #83, T-04): копия задачи со сроком 18.10 рождалась 20.10 уже
 * красной — просроченной с первой секунды. Прошедший срок не копируем: копия
 * получает «сегодня» (конец дня), а начало старого срока теряет смысл и тоже не
 * переносится — оно было частью расписания прежней работы. Будущий срок и
 * начало переносятся как были: дублируют, чтобы сделать то же к тому же сроку.
 */
function cloneSchedule(src: CloneSource, at?: CloneMoment): { startAt?: string; dueAt?: string } {
  const startAt = isoOrUndefined(src.startAt);
  const dueAt = isoOrUndefined(src.dueAt);
  if (at && dueAt && new Date(dueAt).getTime() < at.now.getTime()) {
    return { dueAt: at.endOfToday.toISOString() };
  }
  return {
    ...(startAt ? { startAt } : {}),
    ...(dueAt ? { dueAt } : {}),
  };
}

export function cloneScheduleAndPeople(
  src: CloneSource, actorId: number | null, at?: CloneMoment,
): CloneScheduleAndPeople {
  const assigneeIds = (src.assignees ?? []).map((a) => a.id);
  // У унаследованной задачи без исполнителя (импорт Planfix) копию берёт на себя
  // тот, кто копирует, — как при «В работу» без исполнителя.
  const people = src.objectTypeKey === 'task' && assigneeIds.length === 0 && actorId != null
    ? [actorId]
    : assigneeIds;
  return { ...cloneSchedule(src, at), assigneeIds: people };
}

/**
 * Служебные ключи, которые копия оставляет себе.
 *
 * `_dev` — метка задачи «Разработки»: без неё копия упрётся в правило «срок и
 * исполнитель обязательны» (domain.md). Описания из переноса — содержание
 * задачи, а не её паспорт: Weeek-описание показывается вместо страницы, пока
 * страницу не написали (record-page/model.ts).
 */
const IMPORTED_DESCRIPTION_KEYS: ReadonlySet<string> = new Set([
  '_weeekDescription', '_planfixDescription', '_backlogDescription',
]);

const KEPT_SERVICE_KEYS: ReadonlySet<string> = new Set([
  '_dev', ...IMPORTED_DESCRIPTION_KEYS,
]);

/**
 * Данные для копии записи — для «Дублировать» и для следующей копии
 * повторяющейся задачи.
 *
 * Было (GitLab #83, жучок №207): копия получала data исходной целиком.
 * - Чек-лист приезжал с отметками: «1 из 2» у задачи, которую ещё не начали.
 *   Пункты копируем, отметки снимаем.
 * - Служебные ключи — паспорт исходной записи: _planfixId и _weeekId (по ним
 *   повторный перенос находит запись и правил бы копию вместо исходной),
 *   _commits (коммиты исходной задачи), _mergedInto, отметки разовых миграций.
 *   Копия — новая запись, им у неё не место.
 * - Если у исходной записи уже есть страница в record_pages (#542), копия
 *   получит её напрямую и не должна тянуть устаревшие импортированные описания.
 */
export function cloneableData(
  data: Readonly<Record<string, unknown>> | null | undefined,
  opts?: { hasRecordPage?: boolean },
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data ?? {})) {
    if (key.startsWith('_') && !KEPT_SERVICE_KEYS.has(key)) continue;
    if (opts?.hasRecordPage && IMPORTED_DESCRIPTION_KEYS.has(key)) continue;
    out[key] = key === 'checklist' ? uncheckedChecklist(value) : value;
  }
  return out;
}

/** Пункты чек-листа без отметок; всё, что не похоже на список пунктов, — как есть. */
function uncheckedChecklist(raw: unknown): unknown {
  if (!Array.isArray(raw)) return raw;
  return raw.map((item) => (item && typeof item === 'object' && !Array.isArray(item)
    ? { ...(item as Record<string, unknown>), done: false }
    : item));
}
