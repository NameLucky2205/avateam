import { i18n, t } from '@/i18n';
/*
 * Закрытая задача встаёт на доску — что предложить человеку.
 *
 * Жучки №148 и №158 (QA, 17.10.2026): «Добавить существующую задачу» молча
 * переоткрывала выполненную #60732 — в списке выбора было написано
 * «Выполнена», а после щелчка задача стала «Новой». Сервер теперь отказывает
 * без согласия (409, card-placement.ts), а здесь — что спросить заранее:
 * положить в колонку её статуса или осознанно вернуть в работу.
 *
 * Чистые функции без Vue: проверяются тестами (closed-placement.test.ts).
 * Здесь же — согласие на перенос сверх WIP-лимита колонки (GitLab #107): тот
 * же путь «сервер отказал → спросили → повторили с согласием».
 */

export interface PlacementColumn {
  id: number;
  name: string;
  statusKey: string | null;
}

export interface PlacementTask {
  statusKey: string | null;
  statusName: string | null;
  /** false — статус конечный (выполнена, отменена). */
  statusActive: boolean | null;
  /** Задача уже стоит на другой доске, и статус ведёт то размещение. */
  placed?: boolean;
}

export type PlacementChoice =
  /** В колонку её статуса: статус не меняется. */
  | { kind: 'matching'; column: PlacementColumn }
  /** В выбранную колонку с возвратом в работу — статус станет статусом колонки. */
  | { kind: 'reopen'; column: PlacementColumn }
  /** В выбранную колонку как есть: статус ведёт другая доска и не изменится. */
  | { kind: 'keep'; column: PlacementColumn };

/** Первая по порядку колонка того же статуса — куда закрытая задача встаёт без смены статуса. */
export function columnForStatus<C extends PlacementColumn>(columns: readonly C[], statusKey: string | null): C | null {
  if (statusKey == null) return null;
  return columns.find((c) => c.statusKey === statusKey) ?? null;
}

/**
 * Что предложить, когда закрытую задачу кладут в колонку с другим статусом.
 *
 * null — спрашивать не о чем: задача рабочая, колонка статус не задаёт или
 * задаёт тот же. Иначе — варианты по порядку: сначала безопасный (колонка её
 * статуса, если такая есть), затем выбранная колонка — с возвратом в работу
 * или, когда статус ведёт другая доска, как есть.
 */
export function closedPlacementChoices(
  task: PlacementTask, column: PlacementColumn, columns: readonly PlacementColumn[],
): PlacementChoice[] | null {
  if (task.statusActive !== false) return null;
  if (column.statusKey == null || column.statusKey === task.statusKey) return null;
  const choices: PlacementChoice[] = [];
  const matching = columnForStatus(columns, task.statusKey);
  if (matching) choices.push({ kind: 'matching', column: matching });
  choices.push(task.placed ? { kind: 'keep', column } : { kind: 'reopen', column });
  return choices;
}

/** Пояснение к подтверждению возврата в работу: результат, область, отмена (action-help.md). */
export const REOPEN_HELP = {
  effect: i18n('Задача встанет в колонку и вернётся в работу: её статус станет статусом колонки.'),
  scope: i18n('Только эта задача; подзадачи не меняются.'),
  undo: i18n('Выполните задачу снова — кружком на карточке или в её карточке.'),
} as const;

/** Сервер отказал: колонка вернула бы закрытую задачу в работу (409, code closed_task). */
export function isClosedTaskConflict(e: unknown): boolean {
  return (e as { code?: unknown } | null)?.code === 'closed_task';
}

/** Сервер отказал: в колонке нет места по WIP-лимиту (409, code wip_limit, GitLab #107). */
export function isWipLimitConflict(e: unknown): boolean {
  return (e as { code?: unknown } | null)?.code === 'wip_limit';
}

/** О чём спрашиваем: вернуть закрытую задачу в работу или положить сверх WIP-лимита. */
export type MoveConsentKind = 'reopen' | 'wip';

/** Согласия, с которыми перенос повторяют. */
export interface MoveConsent {
  reopen?: boolean;
  overWip?: boolean;
}

/** Пояснение к подтверждению переноса сверх лимита (action-help.md). */
export const WIP_HELP = {
  effect: i18n('Карточка встанет в колонку, и в ней станет больше задач, чем договорились вести одновременно.'),
  scope: i18n('Только эта задача; лимит колонки не меняется.'),
  undo: i18n('Перенесите карточку обратно или поднимите лимит в меню колонки.'),
} as const;

/** Пояснение к вопросу по его виду. */
export function consentHelp(kind: MoveConsentKind): { effect: string; scope: string; undo: string } {
  const h = kind === 'wip' ? WIP_HELP : REOPEN_HELP;
  return { effect: t(h.effect), scope: t(h.scope), undo: t(h.undo) };
}

/** Самое большее вопросов на один перенос: о закрытой задаче и о лимите. */
const MAX_CONSENTS = 2;

/**
 * Перенос, который при отказе сервера спрашивает человека и повторяется с
 * согласием. false — человек отказался, ничего не перенесено.
 *
 * Спрашиваем о двух вещах, по коду ответа сервера:
 * - closed_task — колонка вернёт закрытую задачу в работу (жучки №148, №158);
 * - wip_limit — в колонке уже столько задач, сколько разрешает лимит (GitLab #107).
 * Заранее не знаем ни того, ни другого: статус ведёт главное размещение, а
 * число карточек в колонке могло измениться в соседней вкладке. Спрашивает
 * сам сервер, и только когда это действительно случится. Каждое согласие
 * добавляется к предыдущим: закрытую задачу в полную колонку спросят дважды.
 */
export async function moveWithReopenConsent(
  move: (opts?: MoveConsent) => Promise<unknown>,
  ask: (message: string, kind: MoveConsentKind) => boolean | Promise<boolean>,
): Promise<boolean> {
  let consent: MoveConsent | undefined;
  for (let asked = 0; ; asked += 1) {
    try {
      await move(consent);
      return true;
    } catch (e) {
      const kind: MoveConsentKind | null = isClosedTaskConflict(e) ? 'reopen' : isWipLimitConflict(e) ? 'wip' : null;
      const already = kind === 'reopen' ? consent?.reopen : consent?.overWip;
      if (!kind || already || asked >= MAX_CONSENTS) throw e;
      const fallback = kind === 'wip' ? t('В колонке нет места по лимиту.') : t('Задача закрыта и вернётся в работу.');
      if (!(await ask(e instanceof Error ? e.message : fallback, kind))) return false;
      consent = { ...consent, ...(kind === 'reopen' ? { reopen: true } : { overWip: true }) };
    }
  }
}

/** Подпись варианта на кнопке. */
export function choiceLabel(choice: PlacementChoice): string {
  if (choice.kind === 'matching') return t('Положить в «{v0}»', { v0: choice.column.name });
  if (choice.kind === 'reopen') return t('Вернуть в работу — в «{v0}»', { v0: choice.column.name });
  return t('Всё равно в «{v0}»', { v0: choice.column.name });
}

/** Пояснение над вариантами: что случится, если положить в выбранную колонку. */
export function closedPlacementNotice(task: PlacementTask, column: PlacementColumn): string {
  const status = task.statusName?.trim() || t('закрыта');
  return task.placed
    ? t('Задача «{v0}». Её статус ведёт другая доска: в «{v1}» она останется «{v2}».', { v0: status, v1: column.name, v2: status })
    : t('Задача «{v0}». В колонке «{v1}» она вернётся в работу.', { v0: status, v1: column.name });
}
