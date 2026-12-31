// GitLab #134 (P0): вики Разработки была без прав — участник видел, правил,
// переносил и удалял любые страницы, включая «Доступы». Здесь — чистые
// правила без базы (dev/wiki-rights.ts).
import { describe, expect, it } from 'vitest';
import {
  canEditWiki, canReadWiki, templateCopyAdminOnly, wikiAccessManageVerdict, wikiAdminOnlyVerdict, wikiBranchVerdict, wikiCreateUnderVerdict, wikiDeleteVerdict, wikiEditVerdict, wikiMoveVerdict, wikiReadVerdict, wikiSecretFileVerdict, wikiSecretVerdict, wikiTemplateProjectScopeVerdict,
  WIKI_ADMIN_ONLY_DENIED, WIKI_BRANCH_DENIED, WIKI_EDIT_DENIED, WIKI_MOVE_ACCESS_SCOPE_DENIED, WIKI_MOVE_OUT_DENIED, WIKI_NOT_FOUND, WIKI_PRIVATE_PROJECT_TEMPLATE_DENIED, WIKI_SECRET_DENIED, WIKI_SECRET_FILE_DENIED, WIKI_STAFF_ONLY,
  type WikiActor, type WikiPageFacts,
} from '../dev/wiki-rights.js';

const member: WikiActor = { role: 'member', userId: 7, isStaff: true };
const admin: WikiActor = { role: 'admin', userId: 1, isStaff: true };
const owner: WikiActor = { role: 'owner', userId: 2, isStaff: true };
const client: WikiActor = { role: 'member', userId: 9, isStaff: false };
const page = (patch: Partial<WikiPageFacts> = {}): WikiPageFacts => ({ createdBy: 3, restricted: false, ...patch });

describe('читать вики', () => {
  it('открытую страницу читает любой сотрудник', () => {
    expect(canReadWiki(member, page())).toBe(true);
  });

  it('закрытую («только администраторам», своя или папкой выше) — только владелец и администратор', () => {
    expect(canReadWiki(member, page({ restricted: true }))).toBe(false);
    expect(canReadWiki(member, page({ restricted: true, createdBy: 7 }))).toBe(false);
    expect(canReadWiki(admin, page({ restricted: true }))).toBe(true);
    expect(canReadWiki(owner, page({ restricted: true }))).toBe(true);
  });

  it('закрытая для участника — как несуществующая: 404, а не 403', () => {
    expect(wikiReadVerdict(member, page({ restricted: true }))).toEqual({ ok: false, status: 404, error: WIKI_NOT_FOUND });
    expect(wikiReadVerdict(member, null)).toEqual({ ok: false, status: 404, error: WIKI_NOT_FOUND });
  });

  it('клиентской учётке вики не отдаётся вовсе', () => {
    expect(canReadWiki(client, page())).toBe(false);
    expect(wikiReadVerdict(client, page())).toEqual({ ok: false, status: 403, error: WIKI_STAFF_ONLY });
  });
});

describe('править, переносить, удалять', () => {
  it('автор — свою, администратор и владелец — любую', () => {
    expect(canEditWiki(member, page({ createdBy: 7 }))).toBe(true);
    expect(canEditWiki(admin, page())).toBe(true);
    expect(canEditWiki(owner, page({ createdBy: null }))).toBe(true);
  });

  it('исторический автор статьи техподдержки остаётся читателем, правит только администратор', () => {
    const article = page({ space: 'helpdesk', createdBy: member.userId });
    expect(canEditWiki(member, article)).toBe(false);
    expect(canEditWiki(admin, article)).toBe(true);
  });

  it('чужую — 403 с объяснением', () => {
    expect(wikiEditVerdict(member, page())).toEqual({ ok: false, status: 403, error: WIKI_EDIT_DENIED });
  });

  it('страницу без автора (перенос из WEEEK) правит только администратор', () => {
    expect(canEditWiki(member, page({ createdBy: null }))).toBe(false);
  });

  it('свою, но закрытую администратором — не видит и не правит (404)', () => {
    expect(wikiEditVerdict(member, page({ createdBy: 7, restricted: true }))).toMatchObject({ ok: false, status: 404 });
  });
});

describe('архив ветки', () => {
  it('администратор — любую', () => {
    expect(wikiBranchVerdict(admin, [page(), page({ createdBy: 99 })])).toEqual({ ok: true });
  });

  it('автор — только если вся ветка его', () => {
    expect(wikiBranchVerdict(member, [page({ createdBy: 7 }), page({ createdBy: 7 })])).toEqual({ ok: true });
    expect(wikiBranchVerdict(member, [page({ createdBy: 7 }), page({ createdBy: 99 })]))
      .toEqual({ ok: false, status: 403, error: WIKI_BRANCH_DENIED });
  });

  it('чужая голова ветки — отказ правки', () => {
    expect(wikiBranchVerdict(member, [page()])).toMatchObject({ ok: false, status: 403, error: WIKI_EDIT_DENIED });
  });
});

describe('пометка «только администраторам»', () => {
  it('ставит и снимает только администратор', () => {
    expect(wikiAdminOnlyVerdict(admin)).toEqual({ ok: true });
    expect(wikiAdminOnlyVerdict(owner)).toEqual({ ok: true });
    expect(wikiAdminOnlyVerdict(member)).toEqual({ ok: false, status: 403, error: WIKI_ADMIN_ONLY_DENIED });
  });
});

describe('пароль или ключ в тексте страницы', () => {
  it('сотруднику — 400: страницу читают все, а закрыть её может только администратор', () => {
    expect(wikiSecretVerdict(member, true)).toEqual({ ok: false, status: 400, error: WIKI_SECRET_DENIED });
  });

  it('администратору и владельцу — можно: страница закроется «только администраторам»', () => {
    expect(wikiSecretVerdict(admin, true)).toEqual({ ok: true });
    expect(wikiSecretVerdict(owner, true)).toEqual({ ok: true });
  });

  it('без нового секрета в тексте — можно всем', () => {
    expect(wikiSecretVerdict(member, false)).toEqual({ ok: true });
  });
});

describe('файл ключей во вложении статьи', () => {
  it('сотруднику — 400, администратору и владельцу — можно, обычный файл — всем', () => {
    expect(wikiSecretFileVerdict(member, true)).toEqual({ ok: false, status: 400, error: WIKI_SECRET_FILE_DENIED });
    expect(wikiSecretFileVerdict(admin, true)).toEqual({ ok: true });
    expect(wikiSecretFileVerdict(owner, true)).toEqual({ ok: true });
    expect(wikiSecretFileVerdict(member, false)).toEqual({ ok: true });
  });
});

// Права на страницу и папку (жучки №238, №243, GitLab #194): владелец
// закрывает ветку «только выбранным» и выдаёт доступ людям и командам.
describe('доступ к странице по списку (GitLab #194)', () => {
  const owner: WikiActor = { role: 'member', userId: 7, isStaff: true };
  const guest: WikiActor = { role: 'member', userId: 8, isStaff: true };
  const admin: WikiActor = { role: 'admin', userId: 1, isStaff: true };
  const open: WikiPageFacts = { createdBy: 7, restricted: false, space: 'wiki' };

  it('страница, закрытая списком, постороннему не видна — 404, как несуществующая', () => {
    const page = { ...open, denied: true };
    expect(canReadWiki(guest, page)).toBe(false);
    expect(wikiReadVerdict(guest, page)).toMatchObject({ ok: false, status: 404 });
    expect(canReadWiki(admin, page)).toBe(true);
  });

  it('доступ «правка» по списку даёт править чужую страницу, «просмотр» — нет', () => {
    expect(canEditWiki(guest, { ...open, editGrant: true })).toBe(true);
    expect(canEditWiki(guest, { ...open, editGrant: false })).toBe(false);
    expect(wikiEditVerdict(guest, open)).toMatchObject({ ok: false, status: 403 });
  });

  it('доступ по списку не открывает закрытое «только администраторам»', () => {
    expect(canEditWiki(guest, { ...open, restricted: true, editGrant: true })).toBe(false);
  });

  it('в базе знаний поддержки список правки не действует — там свои права', () => {
    expect(canEditWiki(guest, { ...open, space: 'helpdesk', editGrant: true })).toBe(false);
  });

  it('доступом управляют автор страницы и администратор', () => {
    expect(wikiAccessManageVerdict(owner, open)).toEqual({ ok: true });
    expect(wikiAccessManageVerdict(admin, open)).toEqual({ ok: true });
    expect(wikiAccessManageVerdict(guest, open)).toMatchObject({ ok: false, status: 403 });
    // Редактор по списку правит текст, но доступ не раздаёт.
    expect(wikiAccessManageVerdict(guest, { ...open, editGrant: true })).toMatchObject({ ok: false, status: 403 });
    expect(wikiAccessManageVerdict(guest, { ...open, denied: true })).toMatchObject({ ok: false, status: 404 });
    expect(wikiAccessManageVerdict(owner, { ...open, space: 'helpdesk' })).toMatchObject({ ok: false, status: 400 });
  });

  it('ветку целиком архивирует и редактор по списку: доступ наследуется вниз', () => {
    const branch = [{ ...open, editGrant: true }, { createdBy: 9, restricted: false, editGrant: true }];
    expect(wikiBranchVerdict(guest, branch)).toEqual({ ok: true });
    expect(wikiBranchVerdict(guest, [{ ...open, editGrant: true }, { createdBy: 9, restricted: false }]))
      .toMatchObject({ ok: false, status: 403 });
  });

  it('в закрытую списком папку страницы добавляет тот, кто вправе её править', () => {
    const folder = { ...open, listed: true };
    expect(wikiCreateUnderVerdict(owner, folder)).toEqual({ ok: true });
    expect(wikiCreateUnderVerdict(guest, { ...folder, editGrant: true })).toEqual({ ok: true });
    expect(wikiCreateUnderVerdict(guest, folder)).toMatchObject({ ok: false, status: 403 });
    expect(wikiCreateUnderVerdict(admin, folder)).toEqual({ ok: true });
    // В открытой папке — как раньше: любой сотрудник.
    expect(wikiCreateUnderVerdict(guest, open)).toEqual({ ok: true });
  });

  // Ревью безопасности 22.11.2026: «правка» по списку не должна превращаться
  // в «опубликовать всем» и «удалить чужое».
  it('удаляет страницу её автор или администратор, но не редактор по списку', () => {
    expect(wikiDeleteVerdict(owner, open)).toEqual({ ok: true });
    expect(wikiDeleteVerdict(admin, open)).toEqual({ ok: true });
    expect(wikiDeleteVerdict(guest, { ...open, editGrant: true })).toMatchObject({ ok: false, status: 403 });
    expect(wikiDeleteVerdict(guest, { ...open, denied: true })).toMatchObject({ ok: false, status: 404 });
  });

  it('из закрытой списком ветки наружу страницу выносит её автор или администратор', () => {
    const inside = { ...open, listed: true, editGrant: true };
    expect(wikiMoveVerdict(guest, inside, false)).toMatchObject({ ok: false, status: 403 });
    // Внутри закрытой ветки редактор переносит свободно.
    expect(wikiMoveVerdict(guest, inside, true)).toEqual({ ok: true });
    expect(wikiMoveVerdict(owner, { ...open, listed: true }, false)).toEqual({ ok: true });
    expect(wikiMoveVerdict(admin, inside, false)).toEqual({ ok: true });
    // Открытая страница — как раньше.
    expect(wikiMoveVerdict(guest, { ...open, editGrant: true }, false)).toEqual({ ok: true });
  });

  // #779: перенос в ДРУГУЮ закрытую папку с иным списком доступа — эскалация прав.
  it('#779: редактор по списку переносит чужую статью только в пределах тех же закрытых предков', () => {
    const inF1: WikiPageFacts = { ...open, listed: true, editGrant: true, restrictedAncestorIds: [10] };

    // Перенос в корень — отказ.
    expect(wikiMoveVerdict(guest, inF1, { listed: false, restrictedBranchIds: [] }))
      .toEqual({ ok: false, status: 403, error: WIKI_MOVE_OUT_DENIED });
    // Перенос в другую закрытую папку F2 (id=20) — отказ!
    expect(wikiMoveVerdict(guest, inF1, { listed: true, restrictedBranchIds: [20] }))
      .toEqual({ ok: false, status: 403, error: WIKI_MOVE_OUT_DENIED });
    // Перенос в открытую подпапку внутри той же F1 — разрешён.
    expect(wikiMoveVerdict(guest, inF1, { listed: true, restrictedBranchIds: [10] })).toEqual({ ok: true });
    // Перестановка среди текущих соседей — разрешена.
    expect(wikiMoveVerdict(guest, inF1, { listed: true, restrictedBranchIds: [10], sameParent: true })).toEqual({ ok: true });

    // Вложенная закрытая папка [10, 15]: выход на уровень [10] расширяет аудиторию — отказ.
    const nested: WikiPageFacts = { ...open, listed: true, editGrant: true, restrictedAncestorIds: [10, 15] };
    expect(wikiMoveVerdict(guest, nested, { listed: true, restrictedBranchIds: [10] }))
      .toEqual({ ok: false, status: 403, error: WIKI_MOVE_OUT_DENIED });
    expect(wikiMoveVerdict(guest, nested, { listed: true, restrictedBranchIds: [10, 15] })).toEqual({ ok: true });

    // Вход в новую закрытую подпапку [10, 30] (другой список/владелец) — отказ.
    expect(wikiMoveVerdict(guest, inF1, { listed: true, restrictedBranchIds: [10, 30] }))
      .toEqual({ ok: false, status: 403, error: WIKI_MOVE_ACCESS_SCOPE_DENIED });

    // Открытая чужая страница с правкой по списку: нельзя увести в закрытую папку F2.
    const openEditable: WikiPageFacts = { ...open, listed: false, editGrant: true, restrictedAncestorIds: [] };
    expect(wikiMoveVerdict(guest, openEditable, { listed: true, restrictedBranchIds: [20] }))
      .toEqual({ ok: false, status: 403, error: WIKI_MOVE_ACCESS_SCOPE_DENIED });
    expect(wikiMoveVerdict(guest, openEditable, { listed: false, restrictedBranchIds: [] })).toEqual({ ok: true });

    // Собственно закрытая страница: перенос к другому родителю — только автор/админ; перестановка на месте — можно.
    const ownRestricted: WikiPageFacts = { ...open, listed: true, ownRestricted: true, editGrant: true, restrictedAncestorIds: [] };
    expect(wikiMoveVerdict(guest, ownRestricted, { listed: false, restrictedBranchIds: [], sameParent: false }))
      .toEqual({ ok: false, status: 403, error: WIKI_MOVE_OUT_DENIED });
    expect(wikiMoveVerdict(guest, ownRestricted, { listed: false, restrictedBranchIds: [], sameParent: true }))
      .toEqual({ ok: true });

    // Назначенный владелец актуальности (ownerId), не являющийся автором (createdBy), тоже не выносит в F2.
    const byOwnerId: WikiPageFacts = { ...inF1, ownerId: guest.userId };
    expect(wikiMoveVerdict(guest, byOwnerId, { listed: true, restrictedBranchIds: [20] }))
      .toEqual({ ok: false, status: 403, error: WIKI_MOVE_OUT_DENIED });

    // Автор статьи и администратор могут переносить в F2 и в корень.
    expect(wikiMoveVerdict(owner, inF1, { listed: true, restrictedBranchIds: [20] })).toEqual({ ok: true });
    expect(wikiMoveVerdict(owner, inF1, { listed: false, restrictedBranchIds: [] })).toEqual({ ok: true });
    expect(wikiMoveVerdict(admin, inF1, { listed: true, restrictedBranchIds: [20] })).toEqual({ ok: true });
  });
});

describe('шаблоны вики: наследование admin_only (#762) и закрытых проектов (#763)', () => {
  it('#762: корень копии из шаблона наследует admin_only от предков, подстраницы сохраняют свой флаг', () => {
    expect(templateCopyAdminOnly(true, false, true)).toBe(true);
    expect(templateCopyAdminOnly(true, true, false)).toBe(true);
    expect(templateCopyAdminOnly(true, false, false)).toBe(false);
    expect(templateCopyAdminOnly(false, false, true)).toBe(false);
    expect(templateCopyAdminOnly(false, true, false)).toBe(true);
  });

  it('#763: вынос копии за пределы закрытого проекта разрешён только его создателю с подтверждением', () => {
    const projectOwner: WikiActor = { role: 'member', userId: 7, isStaff: true };
    const projectMember: WikiActor = { role: 'member', userId: 8, isStaff: true };
    const otherAdmin: WikiActor = { role: 'admin', userId: 1, isStaff: true };

    // Ограничения не теряются — разрешено любому участнику.
    expect(wikiTemplateProjectScopeVerdict(projectMember, [], false)).toEqual({ ok: true });

    // Участник проекта (не создатель) не может вынести шаблон даже с confirmScopeExpansion=true.
    expect(wikiTemplateProjectScopeVerdict(projectMember, [7], false))
      .toEqual({ ok: false, status: 403, error: WIKI_PRIVATE_PROJECT_TEMPLATE_DENIED });
    expect(wikiTemplateProjectScopeVerdict(projectMember, [7], true))
      .toEqual({ ok: false, status: 403, error: WIKI_PRIVATE_PROJECT_TEMPLATE_DENIED });

    // Чужой администратор (не создатель закрытого проекта) — тоже отказ.
    expect(wikiTemplateProjectScopeVerdict(otherAdmin, [7], true))
      .toEqual({ ok: false, status: 403, error: WIKI_PRIVATE_PROJECT_TEMPLATE_DENIED });

    // Создатель проекта без явного подтверждения — отказ; с подтверждением — разрешено.
    expect(wikiTemplateProjectScopeVerdict(projectOwner, [7], false))
      .toEqual({ ok: false, status: 403, error: WIKI_PRIVATE_PROJECT_TEMPLATE_DENIED });
    expect(wikiTemplateProjectScopeVerdict(projectOwner, [7], true)).toEqual({ ok: true });

    // Несколько закрытых проектов, где пользователь владеет только одним — отказ.
    expect(wikiTemplateProjectScopeVerdict(projectOwner, [7, 99], true))
      .toEqual({ ok: false, status: 403, error: WIKI_PRIVATE_PROJECT_TEMPLATE_DENIED });
  });
});
