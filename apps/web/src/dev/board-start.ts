/**
 * Какую доску и какую вкладку «Разработки» показать — по адресу и по памяти.
 *
 * Три жалобы QA от 21.10.2026 сходились в одном месте:
 *  - GitLab #135: ссылка #board=<id> на доску, которой человеку не видно,
 *    молча открывала другую и переписывала адрес — человек думал, что ему
 *    прислали не ту ссылку;
 *  - GitLab #137: без ссылки открывалась последняя доска из браузера, даже
 *    если это закрытый спринт, — рабочий день начинался с архива;
 *  - GitLab #145: вкладка («Отчёты», «Проекты») в адрес не попадала, поэтому
 *    ссылкой на неё нельзя было поделиться, а набранный руками #view=dev
 *    оставлял человека на прежней вкладке.
 *
 * Чистые функции без Vue — проверяются тестами (board-start.test.ts).
 */

/** Минимум доски для выбора: остальное здесь не при чём. */
export interface StartBoard {
  id: number;
  closedAt: string | null;
}

/**
 * Что открыть.
 *
 * `missing` — ссылка ведёт на доску, которой нет в списке человека: её
 * удалили или она в скрытом проекте. Сервер различать эти случаи не даёт,
 * и правильно: «нет доступа» само по себе говорит, что доска существует.
 * `none` — открытых досок нет, а закрытую без ссылки не открываем.
 */
export type StartChoice =
  | { kind: 'board'; id: number }
  | { kind: 'missing'; id: number }
  | { kind: 'none' };

export interface StartInput {
  boards: readonly StartBoard[];
  /** Доска из адреса (#board=<id>); null — ссылки нет. */
  linkId: number | null;
  /** Последняя открытая в этом браузере. */
  lastId: number | null;
  /** Первые открытые доски избранных проектов, в порядке избранного. */
  favoriteIds?: readonly number[];
}

/**
 * Доска при входе: ссылка → последняя открытая → избранный проект → первая.
 *
 * Ссылка главнее всего и не подменяется: недоступная ссылка — это `missing`,
 * а не «откроем что-нибудь». Всё остальное — только открытые доски: закрытая
 * доска открывается лишь по явной ссылке или щелчком в «Архиве».
 */
export function pickStartBoard(input: StartInput): StartChoice {
  const { boards, linkId, lastId, favoriteIds = [] } = input;
  if (linkId != null) {
    return boards.some((b) => b.id === linkId)
      ? { kind: 'board', id: linkId }
      : { kind: 'missing', id: linkId };
  }
  const open = boards.filter((b) => !b.closedAt);
  const isOpen = (id: number | null): id is number => id != null && open.some((b) => b.id === id);
  if (isOpen(lastId)) return { kind: 'board', id: lastId };
  const favorite = favoriteIds.find((id) => isOpen(id));
  if (favorite != null) return { kind: 'board', id: favorite };
  const first = open[0];
  return first ? { kind: 'board', id: first.id } : { kind: 'none' };
}

/** Номер из адреса (доска, статья вики): только целое положительное, всё прочее — «ссылки нет». */
export function parseLinkId(raw: string | null | undefined): number | null {
  if (!raw || !/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/**
 * Экраны «Разработки». Доска — экран по умолчанию, в адрес его не пишем.
 * Прежние имена не меняются: по ним живут сохранённые ссылки. overview, code и
 * people появились с двумя уровнями навигации (GitLab #387, dev-nav.ts),
 * backlog — с экраном очереди проекта (GitLab #380),
 * settings — с «Настройками проекта» (GitLab #397).
 */
export const DEV_SCREENS = [
  'board', 'intake', 'backlog', 'ideas', 'qa', 'mine', 'projects', 'roadmap', 'reports', 'wiki', 'overview', 'code', 'people', 'settings',
] as const;
export type DevScreen = (typeof DEV_SCREENS)[number];

/** Ключ вкладки в адресе. Не `tab`: им карточка записи помечает свою вкладку. */
export const DEV_SCREEN_KEY = 'screen';

/**
 * Вкладка по адресу.
 *
 * Явная вкладка главнее всего. Без неё статья вики в адресе (#wiki=<id>)
 * открывает «Вики»: так выглядели ссылки на статьи до появления ключа вкладки.
 * Неизвестное значение — как отсутствующее, а не ошибка: адрес правят руками.
 */
export function parseDevScreen(raw: string | null | undefined, hasWikiPage = false): DevScreen {
  if ((DEV_SCREENS as readonly string[]).includes(raw ?? '')) return raw as DevScreen;
  return hasWikiPage ? 'wiki' : 'board';
}

/** Значение вкладки для адреса: «Доска» — без ключа, чтобы ссылка на доску оставалась короткой. */
export function devScreenHash(screen: DevScreen): string | null {
  return screen === 'board' ? null : screen;
}
