import express from 'express';
import { parseReportFilter } from '../dev/report-slice.js';
import { z } from 'zod';
import { requireRole, viewerOf } from '../auth/middleware.js';
import { canCreateProjectDocument, createProjectDocument, projectDocumentSchema } from '../dev/project-documents.js';
import { searchWikiPages } from '../dev/wiki-search.js';
import {
  addManualRecordWikiLink, listPageBacklinks, listRecordWikiMentions,
  manualWikiMentionSchema, removeManualRecordWikiLink,
} from '../dev/wiki-links.js';
import { getWikiAccess, setWikiAccess, wikiAccessInputSchema } from '../dev/wiki-page-access.js';
import {
  addWikiComment, deleteWikiComment, editWikiComment, listWikiComments, wikiCommentInputSchema,
} from '../dev/wiki-comments.js';
import {
  getHelpdeskKnowledgeAccess, knowledgeAccessSchema, setHelpdeskKnowledgeAccess,
} from '../helpdesk/knowledge-access.js';
import { listKnowledgeSpaces } from '../knowledge/spaces.js';
import { KB_SEARCH_MISS_SOURCES, recordKbSearchMissSafe } from '../knowledge/ticket-suggestions.js';
import { IMAGE_MAX_BYTES } from '../files/record-images.js';
import { storeWikiImage } from '../files/wiki-images.js';
import {
  storeWikiAttachment,
  ATTACHMENT_MAX_BYTES as WIKI_ATTACHMENT_MAX_BYTES,
} from '../files/wiki-attachments.js';
import { developerReport, managerReport, executiveReport, flowMetrics } from '../dev/reports.js';
import {
  listPages as listWikiPages, getPage as getWikiPage, createPage as createWikiPage,
  updatePage as updateWikiPage, patchPage as patchWikiPage, deletePage as deleteWikiPage,
  setArchived as setWikiArchived, setFavorite as setWikiFavorite,
  duplicatePage as duplicateWikiPage, movePage as moveWikiPage,
  listPageRevisions as listWikiPageRevisions, restorePageRevision as restoreWikiPageRevision,
  listTemplates as listWikiTemplates, createFromTemplate as createWikiPageFromTemplate,
  pageInputSchema, pagePatchSchema, pageMoveSchema, createFromTemplateSchema, wikiSpaceSchema,
} from '../dev/wiki.js';
import {
  ensureWikiReleasePage,
  listProjectWikiReleases,
  readWikiReleasePage,
} from '../dev/wiki-release.js';
import { createApiRouter, recordIdSchema, wrap } from './shared.js';
import { t } from '@avateam/shared';

export const wikiRouter = createApiRouter();

// Отчёт разработчика по умолчанию — про себя: чужую нагрузку смотрят
// руководители, и открывать её всем подряд ни к чему.
wikiRouter.get('/dev/reports/developer', wrap(async (req, res) => {
  const asked = req.query.userId ? Number(req.query.userId) : null;
  const canSeeOthers = req.auth!.role === 'owner' || req.auth!.role === 'admin';
  const userId = asked && canSeeOthers ? asked : req.auth!.userId;
  res.json(await developerReport(userId, viewerOf(req)));
}));

wikiRouter.get('/dev/reports/manager', wrap(async (req, res) => {
  const boardId = Number(req.query.boardId);
  if (!Number.isInteger(boardId) || boardId <= 0) {
    res.status(400).json({ error: t('Нужна доска') }); return;
  }
  const filter = parseReportFilter(req.query);
  if ('error' in filter) { res.status(400).json({ error: filter.error }); return; }
  res.json(await managerReport(boardId, viewerOf(req), filter));
}));

// Поточные метрики доски: cycle/lead time, WIP, факт против оценки (фаза 1).
wikiRouter.get('/dev/reports/flow/:boardId', wrap(async (req, res) => {
  const boardId = Number(req.params.boardId);
  if (!Number.isInteger(boardId) || boardId <= 0) {
    return res.status(400).json({ error: t('Нужен id доски') });
  }
  const filter = parseReportFilter(req.query);
  if ('error' in filter) return res.status(400).json({ error: filter.error });
  res.json(await flowMetrics(boardId, viewerOf(req), filter));
}));

wikiRouter.get('/dev/reports/executive', wrap(async (req, res) => {
  res.json(await executiveReport(viewerOf(req)));
}));

// Два дерева на одном редакторе и хранилище: вики и база знаний техподдержки.
const wikiQuerySchema = z.object({
  space: wikiSpaceSchema.default('wiki'),
  projectId: z.coerce.number().int().positive().optional(),
});
const wikiSearchQuerySchema = z.object({
  q: z.string().trim().max(200).default(''),
  space: z.enum(['wiki', 'helpdesk', 'all']).default('wiki'),
  projectId: z.coerce.number().int().positive().optional(),
  source: z.enum(KB_SEARCH_MISS_SOURCES).default('kb'),
  ticketId: z.coerce.number().int().positive().optional(),
});

// Единый список пространств базы знаний с правами чтения/управления (GitLab #305).
wikiRouter.get('/knowledge/spaces', wrap(async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(await listKnowledgeSpaces(viewerOf(req)));
}));

wikiRouter.get('/dev/wiki', wrap(async (req, res) => {
  const { space, projectId } = wikiQuerySchema.parse(req.query);
  if (space === 'helpdesk' || projectId != null) res.setHeader('Cache-Control', 'private, no-store');
  res.json(await listWikiPages(viewerOf(req), space, { projectId }));
}));

// Статические маршруты регистрируются до '/dev/wiki/:id', иначе ':id' их перехватит.
wikiRouter.get('/dev/wiki/search', wrap(async (req, res) => {
  const { q, space, projectId, source, ticketId } = wikiSearchQuerySchema.parse(req.query);
  const viewer = viewerOf(req);
  res.setHeader('Cache-Control', 'private, no-store');
  const hits = await searchWikiPages(q, viewer, space, projectId != null ? { projectId } : undefined);
  if (hits.length === 0 && q.length >= 3) {
    void recordKbSearchMissSafe({ query: q, space, source, ticketId: ticketId ?? null }, viewer);
  }
  res.json(hits);
}));

wikiRouter.get('/dev/wiki/templates', wrap(async (req, res) => {
  const { space } = wikiQuerySchema.parse(req.query);
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(await listWikiTemplates(viewerOf(req), space));
}));

wikiRouter.post('/dev/wiki/from-template', wrap(async (req, res) => {
  const input = createFromTemplateSchema.parse(req.body ?? {});
  res.status(201).json(await createWikiPageFromTemplate(input, viewerOf(req)));
}));

wikiRouter.get('/dev/wiki/project-releases', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  if (viewer.isStaff === false) { res.status(403).json({ error: t('Доступно сотрудникам') }); return; }
  const projectId = recordIdSchema.parse(req.query.projectId);
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(await listProjectWikiReleases(projectId, viewer));
}));

wikiRouter.get('/dev/wiki/release-page/:boardId', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  if (viewer.isStaff === false) { res.status(403).json({ error: t('Доступно сотрудникам') }); return; }
  const boardId = recordIdSchema.parse(req.params.boardId);
  res.setHeader('Cache-Control', 'private, no-store');
  const data = await readWikiReleasePage(boardId, viewer);
  if (!data) { res.status(404).json({ error: t('Релиз не найден') }); return; }
  res.json(data);
}));

wikiRouter.post('/dev/wiki/release-page/:boardId/ensure', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  if (viewer.isStaff === false) { res.status(403).json({ error: t('Доступно сотрудникам') }); return; }
  const boardId = recordIdSchema.parse(req.params.boardId);
  res.status(201).json(await ensureWikiReleasePage(boardId, viewer));
}));

wikiRouter.get('/dev/wiki/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(404).json({ error: t('Страница не найдена') }); return; }
  const { space } = wikiQuerySchema.parse(req.query);
  if (space === 'helpdesk') res.setHeader('Cache-Control', 'private, no-store');
  const page = await getWikiPage(id, viewerOf(req), space);
  if (!page) { res.status(404).json({ error: t('Страница не найдена') }); return; }
  res.json(page);
}));

wikiRouter.get('/dev/wiki/project-documents/:projectId/permissions', wrap(async (req, res) => {
  const projectId = projectDocumentSchema.shape.projectId.parse(Number(req.params.projectId));
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ canCreateDocument: await canCreateProjectDocument(projectId, viewerOf(req)) });
}));

wikiRouter.post('/dev/wiki/project-documents', wrap(async (req, res) => {
  const input = projectDocumentSchema.parse(req.body);
  res.status(201).json(await createProjectDocument(input, viewerOf(req)));
}));

wikiRouter.post('/dev/wiki', wrap(async (req, res) => {
  const input = pageInputSchema.parse(req.body);
  res.status(201).json(await createWikiPage(input, viewerOf(req)));
}));

wikiRouter.put('/dev/wiki/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(404).json({ error: t('Страница не найдена') }); return; }
  const ok = await updateWikiPage(id, pageInputSchema.parse(req.body), viewerOf(req));
  if (!ok) { res.status(404).json({ error: t('Страница не найдена') }); return; }
  res.json({ ok: true });
}));

// Точечная правка: имя/родитель из дерева, текст из редактора страницы, блоки досок.
wikiRouter.patch('/dev/wiki/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(404).json({ error: t('Страница не найдена') }); return; }
  const updated = await patchWikiPage(id, pagePatchSchema.parse(req.body), viewerOf(req));
  if (!updated) { res.status(404).json({ error: t('Страница не найдена') }); return; }
  res.json({ ok: true, updatedAt: updated.updatedAt });
}));

// Обратные ссылки: какие страницы вики ссылаются на эту страницу (GitLab #306).
wikiRouter.get('/dev/wiki/:id/backlinks', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(404).json({ error: t('Страница не найдена') }); return; }
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(await listPageBacklinks(id, viewerOf(req)));
}));

// Упоминания и ручные привязки статей вики к записи («Упомянуто в статьях», GitLab #306).
wikiRouter.get('/records/:id/wiki-mentions', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(404).json({ error: t('Запись не найдена') }); return; }
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(await listRecordWikiMentions(id, viewerOf(req)));
}));

wikiRouter.post('/records/:id/wiki-mentions', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(404).json({ error: t('Запись не найдена') }); return; }
  const { pageId } = manualWikiMentionSchema.parse(req.body);
  res.status(201).json(await addManualRecordWikiLink(id, pageId, viewerOf(req)));
}));

wikiRouter.delete('/records/:id/wiki-mentions/:pageId', wrap(async (req, res) => {
  const id = Number(req.params.id);
  const pageId = Number(req.params.pageId);
  if (!Number.isInteger(id) || id <= 0) { res.status(404).json({ error: t('Запись не найдена') }); return; }
  if (!Number.isInteger(pageId) || pageId <= 0) { res.status(404).json({ error: t('Страница не найдена') }); return; }
  const ok = await removeManualRecordWikiLink(id, pageId, viewerOf(req));
  if (!ok) { res.status(404).json({ error: t('Связь не найдена') }); return; }
  res.json({ ok: true });
}));

// История версий и восстановление страницы (GitLab #323).
wikiRouter.get('/dev/wiki/:id/revisions', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(404).json({ error: t('Страница не найдена') }); return; }
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(await listWikiPageRevisions(id, viewerOf(req)));
}));

wikiRouter.post('/dev/wiki/:id/revisions/:revId/restore', wrap(async (req, res) => {
  const id = Number(req.params.id);
  const revId = Number(req.params.revId);
  if (!Number.isInteger(id) || id <= 0) { res.status(404).json({ error: t('Страница не найдена') }); return; }
  if (!Number.isInteger(revId) || revId <= 0) { res.status(404).json({ error: t('Версия не найдена') }); return; }
  const page = await restoreWikiPageRevision(id, revId, viewerOf(req));
  if (!page) { res.status(404).json({ error: t('Версия не найдена') }); return; }
  res.json(page);
}));

// Доступ к странице или папке по списку (GitLab #194): читает тот, кто видит
// страницу; меняет её автор или администратор (dev/wiki-page-access.ts).
wikiRouter.get('/dev/wiki/:id/access', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(404).json({ error: t('Страница не найдена') }); return; }
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(await getWikiAccess(id, viewerOf(req)));
}));

wikiRouter.put('/dev/wiki/:id/access', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(404).json({ error: t('Страница не найдена') }); return; }
  res.json(await setWikiAccess(id, wikiAccessInputSchema.parse(req.body), viewerOf(req)));
}));

/*
 * Комментарии к странице (жучок №238): пишет тот, кто читает страницу, — и с
 * доступом «только просмотр». Правила — dev/wiki-rights.ts.
 */
wikiRouter.get('/dev/wiki/:id/comments', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(404).json({ error: t('Страница не найдена') }); return; }
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(await listWikiComments(id, viewerOf(req)));
}));

wikiRouter.post('/dev/wiki/:id/comments', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(404).json({ error: t('Страница не найдена') }); return; }
  res.status(201).json(await addWikiComment(id, wikiCommentInputSchema.parse(req.body), viewerOf(req)));
}));

wikiRouter.put('/dev/wiki-comments/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(404).json({ error: t('Комментарий не найден') }); return; }
  res.json(await editWikiComment(id, wikiCommentInputSchema.parse(req.body), viewerOf(req)));
}));

wikiRouter.delete('/dev/wiki-comments/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(404).json({ error: t('Комментарий не найден') }); return; }
  await deleteWikiComment(id, viewerOf(req));
  res.json({ ok: true });
}));

/**
 * Перенос в дереве с местом среди соседей: вложить, поставить между статьями,
 * поднять уровнем выше (жучок №80). Права — как у PATCH: автор или администратор.
 */
wikiRouter.post('/dev/wiki/:id/move', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(404).json({ error: t('Страница не найдена') }); return; }
  const ok = await moveWikiPage(id, pageMoveSchema.parse(req.body), viewerOf(req));
  if (!ok) { res.status(404).json({ error: t('Страница не найдена') }); return; }
  res.json({ ok: true });
}));

// Картинки статьи: тот же сырой приём, что у страницы записи.
wikiRouter.post(
  '/dev/wiki/:id/images',
  express.raw({ type: '*/*', limit: IMAGE_MAX_BYTES }),
  wrap(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) { res.status(404).json({ error: t('Страница не найдена') }); return; }
    const image = await storeWikiImage(
      viewerOf(req), id, req.body as Buffer,
      typeof req.query.name === 'string' ? req.query.name : undefined,
    );
    res.status(201).json(image);
  })
);

/*
 * Файл в статью вики: договор в PDF, таблица, архив.
 *
 * Приём был написан (storeWikiAttachment) и выдача работала, а маршрута между
 * ними не было: в статью вставлялась только картинка, а документ приходилось
 * класть в задачу и ссылаться оттуда (жучок №62). Потолок свой, вдвое ниже
 * вложения записи, — статья вики не файлопомойка.
 */
wikiRouter.post(
  '/dev/wiki/:id/files',
  express.raw({ type: '*/*', limit: WIKI_ATTACHMENT_MAX_BYTES }),
  wrap(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) { res.status(404).json({ error: t('Страница не найдена') }); return; }
    const file = await storeWikiAttachment(
      viewerOf(req), id, req.body as Buffer,
      typeof req.query.name === 'string' ? req.query.name : undefined,
    );
    res.status(201).json(file);
  })
);

/**
 * Архив статьи и возврат из него. Ветка уезжает целиком: подстраницы без
 * родителя в дереве не показать, и они пропали бы молча.
 */
wikiRouter.post('/dev/wiki/:id/archive', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(404).json({ error: t('Страница не найдена') }); return; }
  const archived = req.body?.archived !== false;
  const n = await setWikiArchived(id, archived, viewerOf(req));
  if (!n) { res.status(404).json({ error: t('Страница не найдена') }); return; }
  res.json({ ok: true, pages: n });
}));

/** Избранное — личное: отметка живёт на паре «страница + человек». */
wikiRouter.post('/dev/wiki/:id/favorite', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(404).json({ error: t('Страница не найдена') }); return; }
  const on = req.body?.favorite !== false;
  await setWikiFavorite(id, viewerOf(req), on);
  res.json({ ok: true, favorite: on });
}));

/** Копия статьи со всей веткой подстраниц — рядом с оригиналом. */
wikiRouter.post('/dev/wiki/:id/duplicate', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(404).json({ error: t('Страница не найдена') }); return; }
  const copy = await duplicateWikiPage(id, viewerOf(req));
  if (!copy) { res.status(404).json({ error: t('Страница не найдена') }); return; }
  res.status(201).json(copy);
}));

wikiRouter.delete('/dev/wiki/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(404).json({ error: t('Страница не найдена') }); return; }
  const ok = await deleteWikiPage(id, viewerOf(req));
  if (!ok) { res.status(404).json({ error: t('Страница не найдена') }); return; }
  res.json({ ok: true });
}));

wikiRouter.get('/helpdesk/knowledge/access', wrap(async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(await getHelpdeskKnowledgeAccess(viewerOf(req)));
}));

wikiRouter.put('/helpdesk/knowledge/access', requireRole('owner', 'admin'), wrap(async (req, res) => {
  const { teamIds } = knowledgeAccessSchema.parse(req.body);
  res.json(await setHelpdeskKnowledgeAccess(viewerOf(req), teamIds));
}));

const knowledgeSearchSchema = z.object({
  q: z.string().trim().max(200).default(''),
  source: z.enum(KB_SEARCH_MISS_SOURCES).default('kb'),
  ticketId: z.coerce.number().int().positive().optional(),
});
wikiRouter.get('/helpdesk/knowledge/search', wrap(async (req, res) => {
  const { q, source, ticketId } = knowledgeSearchSchema.parse(req.query);
  const viewer = viewerOf(req);
  res.setHeader('Cache-Control', 'private, no-store');
  const hits = await searchWikiPages(q, viewer, 'helpdesk');
  if (hits.length === 0 && q.length >= 3) {
    void recordKbSearchMissSafe({ query: q, space: 'helpdesk', source, ticketId: ticketId ?? null }, viewer);
  }
  res.json(hits);
}));
