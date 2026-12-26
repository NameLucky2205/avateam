// Чистая логика экрана «Входящие»: группы строк (от людей / прогон агента),
// тип и метки задачи, возраст, значения формы «Принять».
import type { Board, IntakeAgentStat, IntakeDuplicateHint, IntakeItem } from '../api';
import { pluralRu as plural } from '../lib/format';
import { i18n, intlLocale, t, tp } from '@/i18n';

export { plural };

export type IntakeFilter = 'all' | 'people' | 'agents' | 'dups' | 'snoozed' | 'rejected';

export interface IntakeGroup {
  key: string;
  kind: 'people' | 'run' | 'agent' | 'integration' | 'plain';
  title: string;
  items: IntakeItem[];
  /** Только у прогона агента: доля принятых среди уже разобранных задач этого агента. */
  acceptedPct: number | null;
  /** Только у отклонённых задач одного агента. */
  agentId?: number | null;
}

/** Доля принятых среди разобранных задач агента; null — ещё ничего не разобрано. */
export function acceptedPct(stat: IntakeAgentStat | undefined): number | null {
  return stat && stat.triaged > 0 ? Math.round((stat.accepted / stat.triaged) * 100) : null;
}

/** Задачи одного агента, заведённые не дальше часа друг от друга, считаем одним прогоном. */
const RUN_GAP_MS = 60 * 60 * 1000;

function runStamp(iso: string): string {
  const d = new Date(iso);
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${two(d.getDate())}.${two(d.getMonth() + 1)}, ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/**
 * Разложить входящие по группам макета: сначала задачи от людей, потом прогоны
 * агентов (новые выше), в конце — задачи GitLab, автор которых в ERP не найден.
 * Прогон не хранится в базе: он вычисляется по автору и времени создания.
 */
export function groupIntake(
  items: readonly IntakeItem[],
  agentStats: Readonly<Record<number, IntakeAgentStat>> = {},
): IntakeGroup[] {
  const people = items.filter((i) => i.authorKind === 'person');
  const integration = items.filter((i) => i.authorKind === 'integration');
  const agents = items
    .filter((i) => i.authorKind === 'agent')
    .slice()
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id);

  const groups: IntakeGroup[] = [];
  if (people.length > 0) {
    groups.push({ key: 'people', kind: 'people', title: t('От людей · {v0}', { v0: people.length }), items: people, acceptedPct: null });
  }

  const runs: IntakeItem[][] = [];
  const openRunByAuthor = new Map<number | null, IntakeItem[]>();
  for (const item of agents) {
    const run = openRunByAuthor.get(item.authorId);
    const last = run?.[run.length - 1];
    if (run && last && Date.parse(last.createdAt) - Date.parse(item.createdAt) <= RUN_GAP_MS) {
      run.push(item);
    } else {
      const fresh = [item];
      runs.push(fresh);
      openRunByAuthor.set(item.authorId, fresh);
    }
  }
  for (const run of runs) {
    const first = run[0]!;
    const earliest = run[run.length - 1]!;
    const stat = first.authorId != null ? agentStats[first.authorId] : undefined;
    const n = run.length;
    groups.push({
      key: `run:${first.authorId ?? 0}:${earliest.createdAt}`,
      kind: 'run',
      title: t('Прогон: {v0} · {v1} · {v2} {v3}', { v0: first.authorName ?? t('агент'), v1: runStamp(earliest.createdAt), v2: n, v3: tp(n, ['задача', 'задачи', 'задач'], ['task', 'tasks']) }),
      items: run,
      acceptedPct: acceptedPct(stat),
    });
  }

  if (integration.length > 0) {
    groups.push({
      key: 'integration',
      kind: 'integration',
      title: t('Из GitLab, автор не найден в ERP · {v0}', { v0: integration.length }),
      items: integration,
      acceptedPct: null,
    });
  }
  return groups;
}

/** Остальные задачи того же прогона — для «отклонить так же остальные». */
export function runMates(groups: readonly IntakeGroup[], id: number): IntakeItem[] {
  const run = groups.find((g) => g.kind === 'run' && g.items.some((i) => i.id === id));
  return run ? run.items.filter((i) => i.id !== id) : [];
}

export function matchesFilter(item: IntakeItem, filter: IntakeFilter): boolean {
  if (filter === 'people') return item.authorKind === 'person';
  if (filter === 'agents') return item.authorKind === 'agent';
  if (filter === 'dups') return item.duplicateHints.length > 0;
  return true;
}

// --- Тип и метки ---

export interface IntakeType {
  label: string;
  tone: 'bug' | 'feature';
}

const BUG_RE = /^(?:(?:type|тип)::)?(?:баг|bug|ошибка|дефект)$/i;
const FEATURE_RE = /^(?:(?:type|тип)::)?(?:предложение|улучшение|feature|enhancement|suggestion)$/i;
/** Метки, которые экран уже показывает отдельно: серьёзность и компонент. */
const SHOWN_ELSEWHERE_RE = /^(?:(?:severity|priority|приоритет|серь[её]зность|критичность|area|область|модуль|module)::.*|p[0-3])$/i;

export function intakeType(labels: readonly string[]): IntakeType | null {
  if (labels.some((l) => BUG_RE.test(l.trim()))) return { label: t('Баг'), tone: 'bug' };
  if (labels.some((l) => FEATURE_RE.test(l.trim()))) return { label: t('Предложение'), tone: 'feature' };
  return null;
}

/** Метки GitLab, кроме типа, серьёзности и компонента — те показаны своими значками. */
export function extraLabels(labels: readonly string[], max = 3): string[] {
  return labels
    .map((l) => l.trim())
    .filter((l) => l && !BUG_RE.test(l) && !FEATURE_RE.test(l) && !SHOWN_ELSEWHERE_RE.test(l))
    .slice(0, max);
}

// --- Серьёзность ---

export const SEVERITY_OPTIONS = [
  { value: '', label: i18n('Не указана') },
  { value: 'critical', label: i18n('P0 · блокер') },
  { value: 'high', label: i18n('P1 — Высокий') },
  { value: 'medium', label: i18n('P2 · средняя') },
  { value: 'low', label: i18n('P3 · низкая') },
] as const;

const SEVERITY_ALIAS: Readonly<Record<string, string>> = { p0: 'critical', p1: 'high', p2: 'medium', p3: 'low' };

export function severityKey(raw: string | null | undefined): string {
  const k = (raw ?? '').trim().toLowerCase();
  return SEVERITY_ALIAS[k] ?? k;
}

export function severityLabel(raw: string | null | undefined): string | null {
  const key = severityKey(raw);
  if (!key) return null;
  const found = SEVERITY_OPTIONS.find((o) => o.value === key)?.label;
  return found ? t(found) : (raw ?? null);
}

// --- Возраст и даты ---

export function relativeAge(iso: string, now: Date = new Date()): string {
  const then = new Date(iso);
  const diffMs = now.getTime() - then.getTime();
  const minutes = Math.max(0, Math.floor(diffMs / 60_000));
  if (minutes < 1) return t('только что');
  if (minutes < 60) return t('{v0} мин', { v0: minutes });
  const hours = Math.floor(minutes / 60);
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (then.getTime() >= startOfToday || hours < 12) return t('{v0} ч', { v0: hours });
  const days = Math.floor((startOfToday - new Date(then.getFullYear(), then.getMonth(), then.getDate()).getTime()) / 86_400_000);
  if (days <= 1) return t('вчера');
  if (days <= 30) return t('{v0} дн', { v0: days });
  return then.toLocaleDateString(intlLocale(), { day: '2-digit', month: 'short', year: 'numeric' });
}

export function shortDate(iso: string): string {
  return new Date(iso).toLocaleDateString(intlLocale(), { day: '2-digit', month: 'short', year: 'numeric' });
}

/** Дата «через N дней» в виде ГГГГ-ММ-ДД — для поля даты. */
export function dateInDays(days: number, now: Date = new Date()): string {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

// --- Форма «Принять» ---

export interface AcceptForm {
  projectId: number | null;
  /** Доска; null — «Без размещения на доске», если не стоит needsBoard. */
  boardId: number | null;
  /**
   * Доску должен выбрать человек: у проекта их несколько и прежнего выбора нет.
   * Это не «без доски» — с таким полем задача не принимается вовсе.
   */
  needsBoard: boolean;
  columnId: number | null;
  severity: string;
  area: string;
  assigneeId: number | null;
  reason: string;
}

export function backlogColumnId(board: Board | null | undefined): number | null {
  const cols = board?.columns ?? [];
  return (cols.find((c) => c.stage === 'backlog') ?? cols[0])?.id ?? null;
}

/** Ключ проекта в памяти выбора доски — как в личной раскладке списка досок. */
export const intakeBoardKey = (projectId: number): string => `p${projectId}`;

export interface BoardSuggestion {
  board: Board | null;
  /** Подставить нечего, а выбирать есть из чего — пусть выберет человек. */
  needsBoard: boolean;
}

/**
 * Какую доску предложить для проекта. Первая попавшаяся не годится: у проекта с
 * десятком досок первой стоит давно закрытый по смыслу релиз, и «Принять» в один
 * щелчок отправляло задачу туда. Поэтому: единственная доска — она; несколько —
 * та, что человек выбирал для этого проекта в прошлый раз; иначе — спросить.
 * `projectId = null` — «все проекты»: своей доски нет, выбирать из всех открытых.
 */
export function suggestBoard(
  projectId: number | null,
  openBoards: readonly Board[],
  remembered: Readonly<Record<string, number>>,
): BoardSuggestion {
  const own = projectId == null ? openBoards : openBoards.filter((b) => b.projectId === projectId);
  if (own.length === 0) return { board: null, needsBoard: false };
  if (own.length === 1 && projectId != null) return { board: own[0]!, needsBoard: false };
  const lastId = projectId == null ? undefined : remembered[intakeBoardKey(projectId)];
  const last = lastId == null ? undefined : own.find((b) => b.id === lastId);
  return last ? { board: last, needsBoard: false } : { board: null, needsBoard: true };
}

/**
 * Значения по умолчанию: доска проекта задачи (см. suggestBoard), колонка бэклога,
 * поля — как у задачи. У задачи без проекта и у проекта без открытых досок чужую
 * доску не подставляем: поле «Проект» встаёт на «Все проекты», доску выбирает человек.
 */
export function defaultAcceptForm(
  item: IntakeItem,
  openBoards: readonly Board[],
  assignableIds: ReadonlySet<number>,
  remembered: Readonly<Record<string, number>> = {},
): AcceptForm {
  const own = suggestBoard(item.projectId, openBoards, remembered);
  const hasOwnBoards = item.projectId != null && openBoards.some((b) => b.projectId === item.projectId);
  const board = own.board;
  const needsBoard = hasOwnBoards ? own.needsBoard : openBoards.length > 0;
  const currentId = item.assignees.find((a) => a.role === 'assignee')?.id;
  return {
    projectId: hasOwnBoards ? item.projectId : (needsBoard ? null : item.projectId),
    boardId: board?.id ?? null,
    needsBoard,
    columnId: backlogColumnId(board),
    severity: severityKey(item.severity),
    area: item.area ?? item.module ?? '',
    // Служебная учётка GitLab — автор задачи, а не исполнитель: её не предлагаем.
    assigneeId: currentId != null && assignableIds.has(currentId) && !(item.authorKind === 'integration' && currentId === item.authorId)
      ? currentId : null,
    reason: '',
  };
}

// --- Дубли ---

/** С какой похожести строка говорит «уже в ERP». Ниже бывают соседние задачи одной серии. */
export const SAME_TASK_PCT = 80;

/**
 * Кто закрывается при склейке. Обе задачи во входящих — остаётся более ранняя;
 * подсказка уже в работе — закрывается входящая.
 */
export function mergePlan(
  item: IntakeItem,
  hint: IntakeDuplicateHint,
  inbox: readonly IntakeItem[],
): { sourceId: number; targetId: number } {
  const twin = inbox.find((i) => i.id === hint.id);
  if (twin && (twin.createdAt > item.createdAt || (twin.createdAt === item.createdAt && twin.id > item.id))) {
    return { sourceId: twin.id, targetId: item.id };
  }
  return { sourceId: item.id, targetId: hint.id };
}

/** Следующий дежурный по кругу среди тех, кому можно назначать. */
export function nextDutyUserId(
  userIds: readonly number[],
  cursorIndex: number,
  eligible: ReadonlySet<number>,
): number | null {
  for (let offset = 0; offset < userIds.length; offset++) {
    const id = userIds[(cursorIndex + offset) % userIds.length]!;
    if (eligible.has(id)) return id;
  }
  return null;
}
