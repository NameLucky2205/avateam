/*
 * Кто управляет доской «Разработки» — чистые правила без базы (GitLab #133).
 *
 * Было: маршруты досок проверяли только доступ к доске (assertBoardAccess —
 * видимость её проекта), а не право. Любой участник с доступом создавал и
 * удалял доски, правил и удалял колонки, WIP-лимиты, автоматизацию, архивировал
 * доски (с отменой всех их задач) и закрывал спринты; доску без проекта —
 * любой сотрудник аккаунта.
 *
 * Стало — то, как задумано в коде, но не доведено до маршрутов:
 * - у доски есть создатель (boards.created_by, 0070);
 * - у проекта есть хозяин — создатель с правом настраивать его доступ
 *   (project_access.owner_id, а без строки доступа — автор проекта): именно
 *   его listBoards отдаёт как projectCanManageVisibility.
 * Управляет доской администратор (owner/admin), её создатель и хозяин её
 * проекта. Заводит доску администратор, а в проекте — ещё и хозяин проекта;
 * доска без проекта видна всем, поэтому её заводит только администратор.
 *
 * Работа с карточками (поставить, перенести, оценить, снять, завести задачу в
 * колонке) правом управления не является: её решают права задачи
 * (record-rights.ts) и доступ к доске — как и раньше.
 *
 * Проверяется тестами (__tests__/board-rights.test.ts, test/board-manage-rights.test.ts).
 */
import { isManagerRole, type Verdict } from '../record-rights.js';

const OK: Verdict = { ok: true };
const deny = (error: string): Verdict => ({ ok: false, status: 403, error });

export const BOARD_MANAGE_DENIED =
  'Настраивать доску (колонки, WIP-лимиты, автоматизацию), архивировать её и закрывать спринт '
  + 'может её создатель, создатель её проекта или администратор';
export const BOARD_CREATE_DENIED =
  'Завести доску в проекте может его создатель или администратор';
export const BOARD_CREATE_NO_PROJECT_DENIED =
  'Доску без проекта видят все, поэтому заводит её администратор — выберите свой проект';

/** Человек и доска — всё, что нужно правилу управления. */
export interface BoardManageFacts {
  accountRole: string | null;
  actorId: number;
  /** boards.created_by; null — доска заведена до 0070 или создатель удалён. */
  boardCreatedBy: number | null;
  /** Хозяин проекта доски (project_access.owner_id или автор проекта); null — доска без проекта. */
  projectOwnerId: number | null;
}

export function boardManageVerdict(f: BoardManageFacts): Verdict {
  if (isManagerRole(f.accountRole)) return OK;
  if (f.boardCreatedBy != null && f.boardCreatedBy === f.actorId) return OK;
  if (f.projectOwnerId != null && f.projectOwnerId === f.actorId) return OK;
  return deny(BOARD_MANAGE_DENIED);
}

/** Завести доску (или перенести её) в проект; projectId=null — доска без проекта. */
export function boardCreateVerdict(f: {
  accountRole: string | null;
  actorId: number;
  hasProject: boolean;
  projectOwnerId: number | null;
}): Verdict {
  if (isManagerRole(f.accountRole)) return OK;
  if (!f.hasProject) return deny(BOARD_CREATE_NO_PROJECT_DENIED);
  if (f.projectOwnerId != null && f.projectOwnerId === f.actorId) return OK;
  return deny(BOARD_CREATE_DENIED);
}
