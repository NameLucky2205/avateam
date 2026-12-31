/*
 * Права на вики Разработки — чистые правила без базы (GitLab #134).
 *
 * Было: прав не было. Дерево, страница, правка, перенос, архив и удаление
 * проверяли только аккаунт: участник видел страницы «Доступы» и «Key store» и
 * мог их удалить.
 *
 * Стало (минимальная модель, до прав на пространства — предложение QA #149):
 * - читать — сотрудники аккаунта, как и раньше; внешней учётке (клиенту)
 *   вики не отдаётся вовсе;
 * - страница с пометкой «только администраторам» (admin_only, 0213) — и вся
 *   её ветка: пометка наследуется детьми — видна только владельцу и
 *   администраторам; остальным её как будто нет (404, а не 403: название
 *   закрытой страницы — тоже сведение);
 * - править, переносить, архивировать, удалять, прикладывать картинки и
 *   файлы — автор страницы (created_by) и администратор. Страницы без автора
 *   (перенос из WEEEK) — только администратор;
 * - архив уводит ветку целиком, поэтому не-администратору — только если вся
 *   ветка его;
 * - заводить страницы и папки — любой сотрудник, внутри видимой ему ветки;
 * - ставить и снимать пометку — только администратор;
 * - пароль или ключ в названии или тексте, файл ключей во вложениях (0254):
 *   страница закрывается сама, а сотруднику сохранить такое сервер не даёт.
 *
 * Доступ по списку (GitLab #194, жучки №238, №243; миграция 0277):
 * - автор страницы или папки (и администратор) может закрыть её «только
 *   выбранным» и выдать доступ людям и командам — на просмотр или на правку;
 * - доступ наследуется вниз по дереву: выдан на папку — действует на всё в ней;
 * - закрытая списком ветка для не допущенного — как несуществующая (404);
 * - «правка» по списку даёт править, переносить внутри закрытой ветки и
 *   архивировать, но не раздавать доступ, не удалять и не выносить страницу
 *   из закрытой ветки наружу: это делают автор и администратор;
 * - удаление закрытой папки не открывает её содержимое: режим и список
 *   переходят на поднятые подстраницы;
 * - владелец аккаунта и администраторы видят и правят всё, как и раньше;
 * - на «только администраторам» список не действует, в базе знаний поддержки
 *   права свои (команды поддержки).
 *
 * Комментарии к странице (жучок №238; миграция 0278):
 * - читает и пишет комментарии тот, кто читает страницу, — и с доступом
 *   «только просмотр»: для того они и нужны, что править страницу читатель
 *   не может, а сказать автору об ошибке должен;
 * - свой комментарий правит только тот, кто его написал: чужие слова не
 *   переписывает ни автор страницы, ни администратор;
 * - удаляют комментарий его автор, автор страницы и администратор;
 * - пароль или ключ в комментарии не сохраняется никому и нигде;
 * - на странице не больше 500 комментариев, от одного человека — не больше
 *   20 в минуту.
 *
 * Проверяется тестами (__tests__/wiki-rights.test.ts, wiki-comment-rules.test.ts,
 * test/wiki-access.test.ts, test/wiki-page-comments.test.ts).
 */
import { isManagerRole, type Verdict } from '../record-rights.js';

const OK: Verdict = { ok: true };

export const WIKI_STAFF_ONLY = 'Вики доступна только сотрудникам';
export const WIKI_NOT_FOUND = 'Страница не найдена';
export const WIKI_EDIT_DENIED =
  'Править, переносить, архивировать и удалять страницу вики может её автор или администратор';
export const WIKI_BRANCH_DENIED =
  'В ветке есть чужие страницы — архивировать её целиком может администратор';
export const WIKI_ADMIN_ONLY_DENIED =
  'Закрыть страницу от сотрудников («только администраторам») или открыть её может администратор';
export const WIKI_ACCESS_MANAGE_DENIED =
  'Настраивать доступ к странице может её автор или администратор';
export const WIKI_CREATE_LISTED_DENIED =
  'У вас доступ на просмотр: добавлять страницы в эту папку может её автор, администратор или тот, кому выдана правка';
export const WIKI_DELETE_DENIED =
  'Удалить страницу вики может её автор или администратор';
export const WIKI_MOVE_OUT_DENIED =
  'Страница лежит в папке с доступом только выбранным: вынести её оттуда может автор страницы или администратор';
export const WIKI_MOVE_ACCESS_SCOPE_DENIED =
  'Перенести страницу в другую закрытую папку может её автор или администратор';
export const WIKI_PRIVATE_PROJECT_TEMPLATE_DENIED =
  'Шаблон принадлежит закрытому проекту: создать статью вне этого проекта может только создатель проекта с явным подтверждением';
export const WIKI_PRIVATE_PROJECT_MOVE_DENIED =
  'Перенести страницу из закрытого проекта может только создатель проекта';
export const WIKI_ACCESS_HELPDESK =
  'Доступ к базе знаний поддержки настраивается командами поддержки, а не списком на странице';
export const WIKI_COMMENT_EDIT_DENIED = 'Изменить комментарий может только тот, кто его написал';
export const WIKI_COMMENT_DELETE_DENIED =
  'Удалить комментарий может тот, кто его написал, автор страницы или администратор';
export const WIKI_COMMENT_SECRET_DENIED =
  'Похоже на пароль или ключ доступа. Комментарий читают все, кто видит страницу, — уберите значение и передайте его иначе';
export const WIKI_SECRET_DENIED =
  'Похоже на пароль или ключ доступа. Вики читают все сотрудники, поэтому сохранить такой текст может только ' +
  'администратор — страница сразу закроется «только администраторам». Уберите значение или попросите администратора';
export const WIKI_SECRET_FILE_DENIED =
  'Похоже на файл с ключами или паролями (.env, .pem, .key…). Вики читают все сотрудники, поэтому приложить его ' +
  'может только администратор — статья сразу закроется «только администраторам»';

/** Кто смотрит: роль в аккаунте, id и признак сотрудника — как Viewer. */
export interface WikiActor {
  role: string | null;
  userId: number;
  isStaff: boolean;
}

/** Страница глазами правил: автор, владелец и закрыта ли она (сама или через предка). */
export interface WikiPageFacts {
  createdBy: number | null;
  /** Назначенный владелец статьи базы знаний (GitLab #309). */
  ownerId?: number | null;
  /** Закрыта «только администраторам» — сама или через предка. */
  restricted: boolean;
  space?: WikiSpace;
  /** Закрыта списком доступа (своим или папки выше), и смотрящий в него не входит. */
  denied?: boolean;
  /** Смотрящему выдана «правка» списком — на страницу или на папку выше. */
  editGrant?: boolean;
  /** Страница внутри ветки, закрытой списком (сама закрыта или папка выше). */
  listed?: boolean;
  /** IDs всех предков страницы (строго выше неё), закрытых списком доступа (access_mode = 'restricted'). */
  restrictedAncestorIds?: readonly number[];
  /** Сама страница имеет собственный access_mode = 'restricted'. */
  ownRestricted?: boolean;
}

/** Факты о целевом родителе при переносе страницы (#779). */
export interface WikiMoveTargetFacts {
  /** Целевой родитель находится в ветке, закрытой списком доступа. */
  listed: boolean;
  /** IDs всех закрытых списком узлов на пути целевого родителя (включая самого родителя). */
  restrictedBranchIds: readonly number[];
  /** Целевой родитель совпадает с текущим родителем страницы (перестановка среди соседей). */
  sameParent?: boolean;
}

export type WikiSpace = 'wiki' | 'helpdesk';

export function canReadWiki(actor: WikiActor, page: WikiPageFacts): boolean {
  if (!actor.isStaff) return false;
  return isManagerRole(actor.role) || (!page.restricted && page.denied !== true);
}

export function canEditWiki(actor: WikiActor, page: WikiPageFacts): boolean {
  if (!canReadWiki(actor, page)) return false;
  if (isManagerRole(actor.role)) return true;
  if (page.space === 'helpdesk') return false;
  return (page.createdBy != null && page.createdBy === actor.userId)
    || (page.ownerId != null && page.ownerId === actor.userId)
    || page.editGrant === true;
}

/** Прочитать: невидимая страница — 404, не 403 (название закрытой — тоже сведение). */
export function wikiReadVerdict(actor: WikiActor, page: WikiPageFacts | null): Verdict {
  if (!actor.isStaff) return { ok: false, status: 403, error: WIKI_STAFF_ONLY };
  if (!page || !canReadWiki(actor, page)) return { ok: false, status: 404, error: WIKI_NOT_FOUND };
  return OK;
}

/** Править, перенести, удалить, приложить файл. */
export function wikiEditVerdict(actor: WikiActor, page: WikiPageFacts | null): Verdict {
  const read = wikiReadVerdict(actor, page);
  if (!read.ok) return read;
  return canEditWiki(actor, page!) ? OK : { ok: false, status: 403, error: WIKI_EDIT_DENIED };
}

/** Архивировать ветку: администратор — любую, автор — если все страницы ветки его. */
export function wikiBranchVerdict(actor: WikiActor, branch: readonly WikiPageFacts[]): Verdict {
  const head = branch[0] ?? null;
  const own = wikiEditVerdict(actor, head);
  if (!own.ok) return own;
  if (isManagerRole(actor.role)) return OK;
  return branch.every(
    (p) => p.createdBy === actor.userId || (p.ownerId != null && p.ownerId === actor.userId) || p.editGrant === true,
  )
    ? OK : { ok: false, status: 403, error: WIKI_BRANCH_DENIED };
}

/**
 * Завести страницу внутри parent. В открытой ветке — любой сотрудник, как и
 * раньше; в ветке, закрытой списком, — тот, кто вправе её править: иначе
 * «просмотр» по списку превращался бы в запись в чужую закрытую папку.
 */
export function wikiCreateUnderVerdict(actor: WikiActor, parent: WikiPageFacts): Verdict {
  if (parent.listed !== true || canEditWiki(actor, parent)) return OK;
  return { ok: false, status: 403, error: WIKI_CREATE_LISTED_DENIED };
}

/**
 * Удалить страницу: её автор и администратор. «Правка» по списку удаление не
 * даёт — выданный коллеге доступ не должен стоить автору страницы.
 */
export function wikiDeleteVerdict(actor: WikiActor, page: WikiPageFacts | null): Verdict {
  const edit = wikiEditVerdict(actor, page);
  if (!edit.ok) return edit;
  if (isManagerRole(actor.role) || (page!.createdBy != null && page!.createdBy === actor.userId)) return OK;
  return { ok: false, status: 403, error: WIKI_DELETE_DENIED };
}

/**
 * Перенести страницу под другого родителя (#779).
 *
 * Редактор по списку может переносить чужую страницу только внутри того же
 * набора закрытых списком предков (или переставлять среди текущих соседей).
 * Вынос за пределы любого закрытого предка — в том числе в другую закрытую
 * папку с иным списком доступа — и перенос чужой страницы в новую закрытую
 * папку меняют аудиторию и доступны только автору страницы или администратору.
 */
export function wikiMoveVerdict(
  actor: WikiActor,
  page: WikiPageFacts,
  target: boolean | WikiMoveTargetFacts,
): Verdict {
  const canManageAccess = isManagerRole(actor.role) || (page.createdBy != null && page.createdBy === actor.userId);
  if (canManageAccess) return OK;

  if (typeof target === 'boolean') {
    if (page.listed !== true || target) return OK;
    return { ok: false, status: 403, error: WIKI_MOVE_OUT_DENIED };
  }

  // Перестановка среди текущих соседей родителя не меняет.
  if (target.sameParent === true) return OK;

  // Собственно закрытую списком страницу переносить к другому родителю может
  // только автор или администратор: владелец новой закрытой папки получил бы
  // доступ ко всей ветке (wiki_pass.own).
  if (page.ownRestricted === true) {
    return { ok: false, status: 403, error: WIKI_MOVE_OUT_DENIED };
  }

  const sourceAncestors = page.restrictedAncestorIds ?? [];
  const targetBranch = target.restrictedBranchIds;

  if (sourceAncestors.length > 0) {
    if (!sourceAncestors.every((id) => targetBranch.includes(id))) {
      return { ok: false, status: 403, error: WIKI_MOVE_OUT_DENIED };
    }
  } else if (page.listed === true && !target.listed) {
    return { ok: false, status: 403, error: WIKI_MOVE_OUT_DENIED };
  }

  if (targetBranch.some((id) => !sourceAncestors.includes(id))) {
    return { ok: false, status: 403, error: WIKI_MOVE_ACCESS_SCOPE_DENIED };
  }

  return OK;
}

/**
 * Итоговый флаг admin_only при создании статьи из шаблона (#762):
 * для корня копии учитываются как собственный флаг шаблона, так и
 * унаследованное ограничение любого его предка; для подстраниц — их
 * собственный флаг (ограничение корня наследуется деревом).
 */
export function templateCopyAdminOnly(
  isRoot: boolean,
  ownAdminOnly: boolean,
  inheritedRestricted: boolean,
): boolean {
  return ownAdminOnly || (isRoot && inheritedRestricted);
}

/**
 * Проверка расширения проектной видимости при создании статьи из шаблона (#763):
 * если целевое место теряет ограничение одного или нескольких закрытых проектов
 * шаблона, операция разрешена только создателю каждого такого проекта и только
 * при явном подтверждении (confirmScopeExpansion = true).
 */
export function wikiTemplateProjectScopeVerdict(
  actor: WikiActor,
  lostRestrictedProjectOwnerIds: readonly (number | null)[],
  confirmScopeExpansion: boolean,
): Verdict {
  if (lostRestrictedProjectOwnerIds.length === 0) return OK;
  const ownsAll = lostRestrictedProjectOwnerIds.every(
    (ownerId) => ownerId != null && ownerId === actor.userId,
  );
  if (!ownsAll || !confirmScopeExpansion) {
    return { ok: false, status: 403, error: WIKI_PRIVATE_PROJECT_TEMPLATE_DENIED };
  }
  return OK;
}

/**
 * Настроить доступ к странице: её автор и администратор. Редактор по списку
 * правит текст, но доступ не раздаёт — иначе выданная «правка» незаметно
 * расширялась бы дальше.
 */
export function wikiAccessManageVerdict(actor: WikiActor, page: WikiPageFacts | null): Verdict {
  const read = wikiReadVerdict(actor, page);
  if (!read.ok) return read;
  if (page!.space === 'helpdesk') return { ok: false, status: 400, error: WIKI_ACCESS_HELPDESK };
  if (isManagerRole(actor.role)) return OK;
  return page!.createdBy != null && page!.createdBy === actor.userId
    ? OK : { ok: false, status: 403, error: WIKI_ACCESS_MANAGE_DENIED };
}

/**
 * Сохранить название или текст, в котором появился новый пароль или ключ
 * (распознаёт база, wiki_secret_marks, 0254). Администратору можно: база сразу
 * закроет страницу. Сотруднику — нет: закрытая страница пропала бы и у него
 * самого, а открытой пароль видели бы все (ретест QA 22.10.2026, GitLab #134).
 */
export function wikiSecretVerdict(actor: WikiActor, freshSecret: boolean): Verdict {
  if (!freshSecret || isManagerRole(actor.role)) return OK;
  return { ok: false, status: 400, error: WIKI_SECRET_DENIED };
}

/** Приложить файл ключей (.env, .pem…): администратору — со закрытием статьи, сотруднику — нет. */
export function wikiSecretFileVerdict(actor: WikiActor, secretFile: boolean): Verdict {
  if (!secretFile || isManagerRole(actor.role)) return OK;
  return { ok: false, status: 400, error: WIKI_SECRET_FILE_DENIED };
}

/** Поставить или снять «только администраторам». */
export function wikiAdminOnlyVerdict(actor: WikiActor): Verdict {
  return actor.isStaff && isManagerRole(actor.role) ? OK : { ok: false, status: 403, error: WIKI_ADMIN_ONLY_DENIED };
}

/** Изменить комментарий к странице: только тот, кто его написал, и пока видит страницу. */
export function wikiCommentEditVerdict(actor: WikiActor, page: WikiPageFacts | null, commentAuthorId: number | null): Verdict {
  const read = wikiReadVerdict(actor, page);
  if (!read.ok) return read;
  return commentAuthorId != null && commentAuthorId === actor.userId
    ? OK : { ok: false, status: 403, error: WIKI_COMMENT_EDIT_DENIED };
}

/**
 * Удалить комментарий: его автор, автор страницы и администратор. «Правка» по
 * списку этого не даёт — она про текст страницы, а не про чужие слова.
 */
export function wikiCommentDeleteVerdict(actor: WikiActor, page: WikiPageFacts | null, commentAuthorId: number | null): Verdict {
  const read = wikiReadVerdict(actor, page);
  if (!read.ok) return read;
  if (isManagerRole(actor.role)) return OK;
  const ownComment = commentAuthorId != null && commentAuthorId === actor.userId;
  const ownPage = page!.createdBy != null && page!.createdBy === actor.userId;
  return ownComment || ownPage ? OK : { ok: false, status: 403, error: WIKI_COMMENT_DELETE_DENIED };
}

/**
 * Пароль или ключ в комментарии (распознаёт база, wiki_secret_marks, 0254).
 * Страницу с паролем база закрывает «только администраторам», комментарий —
 * нет: его читают все, кто видит страницу. Поэтому не сохраняем никому и
 * нигде — и на странице «только администраторам»: её могут открыть позже, а
 * комментарии при этом никто не перечитывает. Паролю место в тексте страницы.
 */
export function wikiCommentSecretVerdict(hasSecret: boolean): Verdict {
  return hasSecret ? { ok: false, status: 400, error: WIKI_COMMENT_SECRET_DENIED } : OK;
}

/** Потолки ленты: комментариев на странице и новых от одного человека за минуту. */
export const WIKI_COMMENTS_PER_PAGE = 500;
export const WIKI_COMMENTS_PER_MINUTE = 20;
export const WIKI_COMMENT_PAGE_FULL =
  `На странице уже ${WIKI_COMMENTS_PER_PAGE} комментариев. Удалите устаревшие или перенесите итог обсуждения в текст страницы`;
export const WIKI_COMMENT_TOO_FAST = 'Слишком много комментариев подряд — подождите минуту';

/**
 * Можно ли добавить ещё комментарий. Лента отдаётся целиком, поэтому у неё
 * есть потолок: иначе старые комментарии молча пропали бы из выдачи, а один
 * скрипт раздул бы страницу для всех её читателей.
 */
export function wikiCommentQuotaVerdict(onPage: number, mineLastMinute: number): Verdict {
  if (mineLastMinute >= WIKI_COMMENTS_PER_MINUTE) return { ok: false, status: 429, error: WIKI_COMMENT_TOO_FAST };
  if (onPage >= WIKI_COMMENTS_PER_PAGE) return { ok: false, status: 400, error: WIKI_COMMENT_PAGE_FULL };
  return OK;
}
