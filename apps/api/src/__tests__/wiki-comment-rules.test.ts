// Жучок №238, GitLab #194: комментарии читателей к странице вики.
// Чистые правила без базы (dev/wiki-rights.ts): комментирует тот, кто читает
// страницу; свой комментарий правит только автор; удаляет — автор
// комментария, автор страницы и администратор.
import { describe, expect, it } from 'vitest';
import {
  wikiCommentDeleteVerdict, wikiCommentEditVerdict, wikiCommentQuotaVerdict, wikiCommentSecretVerdict,
  WIKI_COMMENT_PAGE_FULL, WIKI_COMMENT_TOO_FAST, WIKI_COMMENTS_PER_MINUTE, WIKI_COMMENTS_PER_PAGE,
  WIKI_COMMENT_DELETE_DENIED, WIKI_COMMENT_EDIT_DENIED, WIKI_COMMENT_SECRET_DENIED, WIKI_NOT_FOUND, WIKI_STAFF_ONLY,
  type WikiActor, type WikiPageFacts,
} from '../dev/wiki-rights.js';
import { wikiCommentInputSchema, WIKI_COMMENT_MAX } from '../dev/wiki-comments.js';

const reader: WikiActor = { role: 'member', userId: 7, isStaff: true };
const pageAuthor: WikiActor = { role: 'member', userId: 3, isStaff: true };
const admin: WikiActor = { role: 'admin', userId: 1, isStaff: true };
const client: WikiActor = { role: 'member', userId: 9, isStaff: false };
const page = (patch: Partial<WikiPageFacts> = {}): WikiPageFacts => ({ createdBy: 3, restricted: false, ...patch });

describe('изменить комментарий к странице вики', () => {
  it('свой комментарий правит его автор — даже с доступом «только просмотр»', () => {
    expect(wikiCommentEditVerdict(reader, page({ listed: true }), 7)).toEqual({ ok: true });
  });

  it('чужой комментарий не правит никто: ни автор страницы, ни администратор', () => {
    const denied = { ok: false, status: 403, error: WIKI_COMMENT_EDIT_DENIED };
    expect(wikiCommentEditVerdict(pageAuthor, page(), 7)).toEqual(denied);
    expect(wikiCommentEditVerdict(admin, page(), 7)).toEqual(denied);
  });

  it('комментарий без автора (учётку удалили) не правит никто', () => {
    expect(wikiCommentEditVerdict(reader, page(), null)).toMatchObject({ ok: false, status: 403 });
  });

  it('потерял доступ к странице — своего комментария как будто нет: 404', () => {
    expect(wikiCommentEditVerdict(reader, page({ denied: true }), 7)).toEqual({ ok: false, status: 404, error: WIKI_NOT_FOUND });
    expect(wikiCommentEditVerdict(reader, null, 7)).toMatchObject({ status: 404 });
  });

  it('клиентской учётке вики не отдаётся вовсе', () => {
    expect(wikiCommentEditVerdict(client, page(), 9)).toEqual({ ok: false, status: 403, error: WIKI_STAFF_ONLY });
  });
});

describe('удалить комментарий к странице вики', () => {
  it('удаляют автор комментария, автор страницы и администратор', () => {
    expect(wikiCommentDeleteVerdict(reader, page(), 7)).toEqual({ ok: true });
    expect(wikiCommentDeleteVerdict(pageAuthor, page(), 7)).toEqual({ ok: true });
    expect(wikiCommentDeleteVerdict(admin, page(), 7)).toEqual({ ok: true });
  });

  it('чужой комментарий на чужой странице читатель не удаляет; «правка» по списку этого тоже не даёт', () => {
    const denied = { ok: false, status: 403, error: WIKI_COMMENT_DELETE_DENIED };
    expect(wikiCommentDeleteVerdict(reader, page(), 5)).toEqual(denied);
    expect(wikiCommentDeleteVerdict(reader, page({ editGrant: true }), 5)).toEqual(denied);
  });

  it('у страницы без автора (перенос из WEEEK) чужие комментарии удаляет только администратор', () => {
    expect(wikiCommentDeleteVerdict(reader, page({ createdBy: null }), 5)).toMatchObject({ ok: false, status: 403 });
    expect(wikiCommentDeleteVerdict(admin, page({ createdBy: null }), 5)).toEqual({ ok: true });
  });

  it('невидимая страница — 404 и для своего комментария', () => {
    expect(wikiCommentDeleteVerdict(reader, page({ restricted: true }), 7)).toMatchObject({ status: 404 });
  });
});

describe('пароль в комментарии', () => {
  it('не сохраняется никому и нигде: комментарий читают все, кто видит страницу', () => {
    expect(wikiCommentSecretVerdict(true)).toEqual({ ok: false, status: 400, error: WIKI_COMMENT_SECRET_DENIED });
  });

  it('обычный текст проходит', () => {
    expect(wikiCommentSecretVerdict(false)).toEqual({ ok: true });
  });
});

describe('потолок ленты комментариев', () => {
  it('пока места хватает и человек не частит — можно', () => {
    expect(wikiCommentQuotaVerdict(0, 0)).toEqual({ ok: true });
    expect(wikiCommentQuotaVerdict(WIKI_COMMENTS_PER_PAGE - 1, WIKI_COMMENTS_PER_MINUTE - 1)).toEqual({ ok: true });
  });

  it('страница заполнена — 400 с подсказкой, что делать', () => {
    expect(wikiCommentQuotaVerdict(WIKI_COMMENTS_PER_PAGE, 0)).toEqual({ ok: false, status: 400, error: WIKI_COMMENT_PAGE_FULL });
  });

  it('больше двадцати комментариев за минуту от одного человека — 429', () => {
    expect(wikiCommentQuotaVerdict(3, WIKI_COMMENTS_PER_MINUTE)).toEqual({ ok: false, status: 429, error: WIKI_COMMENT_TOO_FAST });
  });
});

describe('текст комментария на входе', () => {
  it('обрезает пробелы по краям и не принимает пустой', () => {
    expect(wikiCommentInputSchema.parse({ text: '  Уточните срок  ' })).toEqual({ text: 'Уточните срок' });
    expect(wikiCommentInputSchema.safeParse({ text: '   ' }).success).toBe(false);
    expect(wikiCommentInputSchema.safeParse({}).success).toBe(false);
  });

  it(`длиннее ${WIKI_COMMENT_MAX} знаков не принимает`, () => {
    expect(wikiCommentInputSchema.safeParse({ text: 'я'.repeat(WIKI_COMMENT_MAX) }).success).toBe(true);
    expect(wikiCommentInputSchema.safeParse({ text: 'я'.repeat(WIKI_COMMENT_MAX + 1) }).success).toBe(false);
  });
});
