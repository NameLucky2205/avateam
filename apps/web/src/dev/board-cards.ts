/**
 * Карточки колонки: порядок и счёт остатка работы.
 *
 * Обе вещи ломались тихо и обе — жалобами с боевого стенда.
 *
 * Порядок (жучок №65): список приходил с сервера уже отсортированным по рангу,
 * и доска просто фильтровала его по колонке. Перенос внутри колонки меняет
 * ранг карточки на месте, порядка массива не трогая, — карточку тащили вверх,
 * отпускали, и она оставалась там же. Сервер новый ранг сохранял исправно, но
 * увидеть это можно было только после F5.
 *
 * Счёт (жучок №56): плитка доски обещала «8 задач» там, где незакрытых не было
 * ни одной, — считались все карточки подряд, вместе с выполненными.
 *
 * Чистые функции без Vue: проверяются тестами (board-cards.test.ts).
 */

import {
  normalizeTaskComponent,
  normalizeTaskDiscipline,
  normalizeTaskEnvironment,
  normalizeTaskSeverity,
  TASK_COMPONENTS,
  TASK_ENVIRONMENTS,
  type TaskSeverity,
} from '@avateam/shared';
import type { RecordLink } from '../api';
import { taskKey } from './board-git';
import { i18n, t } from '@/i18n';

/** Минимум, который нужен для счёта: остальные поля карточки здесь не при чём. */
export interface CountableCard {
  /** null — у записи нет статуса; такую считаем незакрытой. */
  statusActive: boolean | null;
}

/** Минимум для раскладки по колонкам. */
export interface OrderableCard {
  id: number;
  columnId: number;
  rank: number;
  statusActive?: boolean | null;
  /** Конвенция модуля задач: 1 высокий, 2 средний, 3 низкий, null — без приоритета. */
  priority?: number | null;
  dueAt?: string | null;
}

/**
 * Чем упорядочены карточки в колонке.
 *
 * `manual` — тем, как их разложили мышью (ранг). Остальные два — правило,
 * которое считает сам экран: жучок №66 просил «открытые сверху, закрытые снизу
 * + сортировка задач по приоритету», потому что в колонке на полсотни карточек
 * раскладывать руками бессмысленно.
 *
 * Ранг при этом никуда не девается: вернув «вручную», человек получает свою
 * прежнюю раскладку, а не перемешанный список.
 */
export type BoardSort = 'manual' | 'priority' | 'due';

export interface ColumnOrderOptions {
  sort?: BoardSort;
  /** Выполненные — в конец колонки, каким бы ни был порядок остальных. */
  doneLast?: boolean;
}

/** Без приоритета — в конец: «не назначен» не должно опережать «низкий». */
const NO_PRIORITY = 9;

function byRank(a: OrderableCard, b: OrderableCard): number {
  return a.rank - b.rank || a.id - b.id;
}

function dueTime(c: OrderableCard): number {
  return c.dueAt ? new Date(c.dueAt).getTime() : Infinity;
}

/**
 * Незакрытые карточки. Неизвестный статус — не то же самое, что выполненный:
 * ноль в счётчике означал бы «работы нет», а это утверждение, а не пробел.
 */
export function openCardCount(cards: readonly CountableCard[]): number {
  return cards.filter((c) => c.statusActive !== false).length;
}

/**
 * Оба счётчика доски из её карточек: открытые по статусу и все.
 *
 * Список досок слева обновлял после загрузки карточек только «открытые», а
 * «из скольких» оставалось прежним — после «Снять с доски» и добавления
 * подпись врала до F5 (жучок №135). Считаем оба из одного списка.
 */
export function boardCounts(cards: readonly CountableCard[]): { cardCount: number; totalCount: number } {
  return { cardCount: openCardCount(cards), totalCount: cards.length };
}

/**
 * Подпись доски в списке: всегда оба числа.
 *
 * Было «3 задач» у доски, где карточек 120: число без подписи читали как
 * общее, а это остаток работы (жучок №135, аудит: сумма по списку 554 при
 * 4942 карточках). «Открыто» считается по статусу задачи, а не по колонке.
 */
export function boardCountLabel(b: { cardCount: number; totalCount?: number }): string {
  const total = Math.max(b.totalCount ?? b.cardCount, b.cardCount);
  if (total === 0) return t('нет задач');
  return t('открыто {v0} из {v1}', { v0: b.cardCount, v1: total });
}

/**
 * Карточки колонки в нужном порядке.
 *
 * По умолчанию — ранг, затем id: та же сортировка, что в SQL, иначе две
 * карточки с равным рангом менялись бы местами при каждой перерисовке.
 *
 * Правило «выполненные вниз» применяется поверх любого порядка: закрытая
 * задача остаётся видимой (её не прячут), но перестаёт занимать верх колонки.
 */
export function cardsInColumn<T extends OrderableCard>(
  cards: readonly T[], columnId: number, opts: ColumnOrderOptions = {}
): T[] {
  const { sort = 'manual', doneLast = false } = opts;
  return cards
    .filter((c) => c.columnId === columnId)
    .sort((a, b) => {
      if (doneLast) {
        const da = a.statusActive === false ? 1 : 0;
        const db = b.statusActive === false ? 1 : 0;
        if (da !== db) return da - db;
      }
      if (sort === 'priority') {
        const pa = a.priority ?? NO_PRIORITY;
        const pb = b.priority ?? NO_PRIORITY;
        if (pa !== pb) return pa - pb;
      }
      if (sort === 'due') {
        const ta = dueTime(a);
        const tb = dueTime(b);
        if (ta !== tb) return ta - tb;
      }
      return byRank(a, b);
    });
}

/**
 * Подсказка к номеру карточки на доске.
 *
 * Одна задача живёт под двумя номерами: на доске — номер Weeek («#2862»), в
 * «Задачах», в поиске и в ссылке — номер записи («#55740»). Без подписи это
 * выглядело как две разные задачи (жучок №150). Номер на доске оставляем —
 * под ним задачу знает команда, — но называем, что это за номер.
 */
export function boardNumberTitle(seq: number | null | undefined, id: number): string {
  if (seq == null || seq === id) return t('Номер задачи #{v0}', { v0: id });
  return t('Номер на доске #{v0}. В «Задачах», в поиске и в ссылке эта задача — #{v1}', { v0: seq, v1: id });
}

/** Ключ ERP одинаков на доске и в списке. Отличающийся номер из Weeek оставляем рядом. */
export function boardCardKey(seq: number | null | undefined, id: number, projectKey?: string | null): string {
  const key = taskKey(id, projectKey);
  return seq != null && seq !== id ? `${key} · #${seq}` : key;
}

export function isDoneTarget(column?: { stage?: string; statusKey?: string | null }): boolean {
  return column?.stage === 'done' || column?.statusKey === 'done';
}

/**
 * Статус завершает задачу: конечный, но не отмена. По нему общая карточка,
 * список и общий канбан решают, спрашивать ли про открытый блокер; сервер
 * тем же правилом решает, оставлять ли след в ленте (dev/blocked-close.ts).
 */
export function isCompletingStatus(status?: { key: string; active?: boolean | null } | null): boolean {
  return !!status && status.active === false && status.key !== 'cancelled';
}

/**
 * Спросить про открытый блокер вне «Разработки». Диалог не ответил (сеть, нет
 * доступа к связям) — не мешаем: предупреждение полезно, но работу не блокирует,
 * а след в ленте сервер оставит и так.
 */
export async function confirmBlockedClose(
  dialog: { ask: (source: number, column?: string) => Promise<boolean> } | null | undefined,
  recordId: number,
  column?: string,
): Promise<boolean> {
  if (!dialog) return true;
  try {
    return await dialog.ask(recordId, column);
  } catch {
    return true;
  }
}

/** Больше стольких задач разом на блокеры не проверяем: по запросу связей на каждую. */
export const BLOCKED_BULK_LIMIT = 25;

export const BLOCKED_BULK_HELP = {
  effect: i18n('Выбранные задачи перейдут в завершающий статус, в ленте заблокированных останется отметка.'),
  scope: i18n('Все выбранные задачи, а не только заблокированные.'),
  undo: i18n('Статус каждой задачи возвращается вручную.'),
};

/**
 * Какие из выбранных задач ждут открытого блокера — той же проверкой, что у
 * диалога (blockersFromLinks). Связи не прочитались — задачу не считаем
 * заблокированной: вопрос полезен, но пакет не останавливает. Выбор больше
 * BLOCKED_BULK_LIMIT не проверяем вовсе — половинчатый ответ хуже никакого,
 * а след в ленте сервер оставит и так.
 */
export async function findBlockedTasks(
  ids: readonly number[],
  loadLinks: (id: number) => Promise<readonly RecordLink[]>,
): Promise<Array<{ id: number; card: BlockerFilterableCard }>> {
  if (ids.length > BLOCKED_BULK_LIMIT) return [];
  const cards = await Promise.all(ids.map(async (id) => {
    try {
      return { id, card: blockersFromLinks(await loadLinks(id)) };
    } catch {
      return { id, card: { blockedByCount: 0 } as BlockerFilterableCard };
    }
  }));
  return cards.filter((item) => (item.card.blockedByCount ?? 0) > 0);
}

/** Вопрос перед пакетным завершением: «AVA-5 (ждёт AVA-8), AVA-6 (ждёт AVA-9 +1)». */
export function blockedBulkQuestion(blocked: ReadonlyArray<{ id: number; card: BlockerFilterableCard }>): string {
  const list = blocked
    .map((item) => `${taskKey(item.id)} (${formatBlockedBadgeLabel(item.card).replace(/^Ждёт/, 'ждёт')})`)
    .join(', ');
  return blocked.length === 1
    ? t('Задача заблокирована: {v0}.\n\nВсё равно завершить выбранное?', { v0: list })
    : t('Задачи заблокированы: {v0}.\n\nВсё равно завершить выбранное?', { v0: list });
}

/** Режим фильтрации карточек доски по связям блокировки (GitLab #335). */
export type BlockerFilter = 'all' | 'blocked' | 'blocking';

export interface BlockerEntryView {
  id?: number;
  key: string;
  title: string;
  projectId?: number | null;
  projectName?: string | null;
  crossProject?: boolean;
  hidden?: boolean;
}

export interface BlockerFilterableCard {
  blockedByCount?: number;
  blockingCount?: number;
  blockedByKeys?: string[];
  blockedByTitles?: string[];
  blockedBy?: BlockerEntryView[];
}

/** A blocks B и B depends A описывают один блокер для B. */
export function blockersFromLinks(links: readonly RecordLink[]): BlockerFilterableCard {
  const entries = new Map<number, { id: number; key: string; title: string }>();
  for (const link of links) {
    if (!(link.kind === 'blocks' && link.dir === 'in') && !(link.kind === 'depends' && link.dir === 'out')) continue;
    // Сервер учитывает конечные статусы и дубли. Для старого ответа доступны лишь ключи статусов.
    if (!(link.otherOpen ?? (link.otherStatusKey !== 'done' && link.otherStatusKey !== 'cancelled'))) continue;
    entries.set(link.otherId, { id: link.otherId, key: taskKey(link.otherId), title: link.otherTitle });
  }
  return { blockedByCount: entries.size, blockedBy: [...entries.values()] };
}

/** Проходит ли карточка фильтр «Заблокированные» / «Блокирует». */
export function matchesBlockerFilter(card: BlockerFilterableCard, filter: BlockerFilter): boolean {
  if (filter === 'blocked') return (card.blockedByCount ?? 0) > 0;
  if (filter === 'blocking') return (card.blockingCount ?? 0) > 0;
  return true;
}

/** Короткая подпись бейджа блокера на карточке: «Ждёт AVA-61234» или «Ждёт AVA-61234 +1». */
export function formatBlockedBadgeLabel(card: BlockerFilterableCard): string {
  const entries = card.blockedBy ?? [];
  const allHidden = entries.length > 0 && entries.every((b) => b.hidden);
  const count = card.blockedByCount ?? entries.length ?? card.blockedByKeys?.length ?? 0;
  if (count <= 0) return '';
  if (allHidden) {
    return count > 1 ? t('Ждёт скрытый проект ({v0})', { v0: count }) : t('Ждёт скрытый проект');
  }
  const keys = (card.blockedByKeys?.length
    ? card.blockedByKeys
    : entries.map((b) => b.key)
  ).filter(Boolean);
  if (keys.length > 0) {
    const extra = count - 1;
    return extra > 0 ? t('Ждёт {v0} +{v1}', { v0: keys[0], v1: extra }) : t('Ждёт {v0}', { v0: keys[0] });
  }
  return t('Ждёт ({v0})', { v0: count });
}

/** Развёрнутая подсказка к бейджу блокера: ключи, названия и чужой проект (или маска). */
export function formatBlockedBadgeTitle(card: BlockerFilterableCard): string {
  const count = card.blockedByCount ?? card.blockedBy?.length ?? card.blockedByKeys?.length ?? 0;
  if (card.blockedBy && card.blockedBy.length > 0) {
    const parts = card.blockedBy.map((b) => {
      if (b.hidden) return b.title;
      const proj = b.crossProject && b.projectName ? ` (${b.projectName})` : '';
      return `${b.key} — ${b.title}${proj}`;
    });
    return t('Заблокирована ({v0}): {v1}', { v0: count, v1: parts.join(', ') });
  }
  const titles = (card.blockedByTitles ?? []).filter(Boolean);
  if (titles.length > 0) return t('Заблокирована ({v0}): {v1}', { v0: count, v1: titles.join(', ') });
  const keys = (card.blockedByKeys ?? []).filter(Boolean);
  if (keys.length > 0) return t('Заблокирована ({v0}): {v1}', { v0: count, v1: keys.join(', ') });
  return t('Заблокирована ({v0})', { v0: count });
}

/** Кросс-проектные блокеры карточки (GitLab #432). */
export function crossProjectBlockersOf(card: BlockerFilterableCard): BlockerEntryView[] {
  return (card.blockedBy ?? []).filter((b) => b.crossProject === true);
}

/** Короткая подпись чипа кросс-проектного блокера: проект или «Скрытый проект». */
export function formatCrossProjectBlockerLabel(card: BlockerFilterableCard): string {
  const cross = crossProjectBlockersOf(card);
  if (cross.length === 0) return '';
  const visibleProjects = [...new Set(
    cross.filter((b) => !b.hidden && b.projectName).map((b) => b.projectName!),
  )];
  const hasHidden = cross.some((b) => b.hidden || !b.projectName);
  if (visibleProjects.length > 0) {
    const extra = visibleProjects.length - 1 + (hasHidden ? 1 : 0);
    return extra > 0 ? t('Другой проект: {v0} +{v1}', { v0: visibleProjects[0], v1: extra }) : t('Другой проект: {v0}', { v0: visibleProjects[0] });
  }
  return cross.length > 1 ? t('Скрытый проект ({v0})', { v0: cross.length }) : t('Скрытый проект');
}

/** Подсказка чипа кросс-проектного блокера на карточке. */
export function formatCrossProjectBlockerTitle(card: BlockerFilterableCard): string {
  const cross = crossProjectBlockersOf(card);
  if (cross.length === 0) return '';
  const parts = cross.map((b) =>
    b.hidden
      ? b.title
      : `${b.projectName ? `${b.projectName}: ` : ''}${b.key} — ${b.title}`,
  );
  return t('Блокер из другого проекта: {v0}', { v0: parts.join(', ') });
}

/** Текст предупреждения при переносе заблокированной карточки в колонку «Готово». */
export function openBlockerDropMessage(card: BlockerFilterableCard, targetColumnName: string): string {
  const label = formatBlockedBadgeLabel(card) || t('есть открытые блокеры');
  const col = targetColumnName.trim() || t('Готово');
  return t('Задача заблокирована: {v0}. Всё равно перенести в «{v1}»?', { v0: label, v1: col });
}

export interface CardMetaFilterable {
  severity?: TaskSeverity | string | null;
  component?: string | null;
  environment?: string | null;
  discipline?: string | null;
}

export interface CardMetaFilter {
  severity?: TaskSeverity | string | null;
  component?: string | null;
  environment?: string | null;
  /** Направление работы (GitLab #359); NO_DISCIPLINE — задачи без направления. */
  discipline?: string | null;
}

/** Значение фильтра «без направления»: так находят задачи, которые ещё не разобраны. */
export const NO_DISCIPLINE = 'none';

/** Пилюля направления на карточке: нейтральная, как у компонента. */
export const DISCIPLINE_BADGE_CLASS = 'border-border/70 bg-background font-medium text-foreground/70';

/**
 * Классы пилюли серьёзности на карточке доски (GitLab #338):
 * цвет ТОЛЬКО у P0 (красный) и P1 (янтарный); P2 и P3 — строго нейтральный серый.
 */
export function severityBadgeClass(severity: unknown): string {
  const norm = normalizeTaskSeverity(severity);
  if (norm === 'P0') {
    return 'border-status-danger-border bg-status-danger-bg text-status-danger-fg font-semibold';
  }
  if (norm === 'P1') {
    return 'border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-fg)] font-semibold';
  }
  return 'border-border/70 bg-muted/60 text-muted-foreground font-medium';
}

/** Проходит ли карточка фильтры по серьёзности, компоненту, окружению (GitLab #338) и направлению (GitLab #359). */
export function matchesCardMetaFilters(card: CardMetaFilterable, filter: CardMetaFilter): boolean {
  const wantedSev = normalizeTaskSeverity(filter.severity);
  if (wantedSev && normalizeTaskSeverity(card.severity) !== wantedSev) return false;

  const wantedComp = normalizeTaskComponent(filter.component);
  if (wantedComp && normalizeTaskComponent(card.component) !== wantedComp) return false;

  const wantedEnv = normalizeTaskEnvironment(filter.environment);
  if (wantedEnv && normalizeTaskEnvironment(card.environment) !== wantedEnv) return false;

  if (filter.discipline === NO_DISCIPLINE) {
    if (normalizeTaskDiscipline(card.discipline)) return false;
  } else {
    const wantedDisc = normalizeTaskDiscipline(filter.discipline);
    if (wantedDisc && normalizeTaskDiscipline(card.discipline) !== wantedDisc) return false;
  }

  return true;
}

/**
 * Список значений компонентов и окружений для фильтров доски:
 * канонические пресеты + любые кастомные значения (напр. `saastest`), встретившиеся на карточках.
 */
export function collectCardMetaOptions(cards: readonly CardMetaFilterable[]): {
  components: string[];
  environments: string[];
} {
  const compSet = new Set<string>(TASK_COMPONENTS);
  const envSet = new Set<string>(TASK_ENVIRONMENTS);
  for (const c of cards) {
    const comp = normalizeTaskComponent(c.component);
    if (comp) compSet.add(comp);
    const env = normalizeTaskEnvironment(c.environment);
    if (env) envSet.add(env);
  }
  return {
    components: [...compSet],
    environments: [...envSet],
  };
}
