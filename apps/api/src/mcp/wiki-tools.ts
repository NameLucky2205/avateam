// MCP-инструменты вики: поиск, чтение, создание и обновление страниц (Milestone #25, #318).
//
// Все проверки прав идут через те же серверные функции, что и HTTP-API вики
// (../dev/wiki-access.ts, ../dev/wiki.ts, ../helpdesk/knowledge-access.ts):
// внешним учёткам, закрытым веткам (admin_only) и страницам со списком доступа
// (dev_wiki_access) возвращается явная ошибка доступа, а не пустой результат.

import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { canReadHelpdeskKnowledge } from '../helpdesk/knowledge-access.js';
import { assertProjectAccess } from '../dev/project-access.js';
import {
  assertWikiEditable,
  assertWikiReadable,
  assertWikiStaff,
} from '../dev/wiki-access.js';
import { searchWikiPagesFts, type WikiSearchSpace } from '../dev/wiki-search.js';
import { recordKbSearchMissSafe } from '../knowledge/ticket-suggestions.js';
import {
  addWikiComment,
  listWikiComments,
  WIKI_COMMENT_MAX,
  wikiCommentInputSchema,
} from '../dev/wiki-comments.js';
import {
  createPage,
  getPage,
  listPageRevisions,
  listPages,
  movePage,
  pageInputSchema,
  pageMoveSchema,
  pagePatchSchema,
  patchPage,
  restorePageRevision,
  setArchived,
  type WikiPageMeta,
  type WikiPageRevision,
} from '../dev/wiki.js';
import type { WikiSpace } from '../dev/wiki-rights.js';
import {
  asObject,
  FORBIDDEN,
  InvalidToolArgs,
  NOT_FOUND,
  optionalBoolean,
  optionalEnum,
  optionalId,
  optionalLimit,
  optionalString,
  requireId,
  requireString,
  type McpTool,
} from './args.js';
import { t } from '@avateam/shared';

const WIKI_SPACES = ['wiki', 'helpdesk'] as const;
const WIKI_SEARCH_SPACES = ['wiki', 'helpdesk', 'all'] as const;
const WIKI_KINDS = ['page', 'folder'] as const;
const MAX_TITLE_LEN = 200;
const MAX_CONTENT_LEN = 400_000;
const MAX_QUERY_LEN = 200;
const DEFAULT_SEARCH_LIMIT = 20;
const MAX_SEARCH_LIMIT = 50;
const DEFAULT_REVISIONS_LIMIT = 20;
const MAX_REVISIONS_LIMIT = 100;
const MAX_DIFF_LINES = 200;

export interface WikiTreeNode {
  id: number;
  title: string;
  kind: 'page' | 'folder';
  position: number;
  parentId: number | null;
  space: WikiSpace;
  archivedAt: string | null;
  canEdit: boolean;
  restricted: boolean;
  accessMode?: 'all' | 'restricted';
  updatedAt: string;
  children: WikiTreeNode[];
}

/** Собрать упорядоченное дерево страниц (position ASC, id ASC) из плоского списка. */
export function buildWikiTree(pages: readonly WikiPageMeta[], rootParentId: number | null = null): WikiTreeNode[] {
  const byId = new Map<number, WikiTreeNode>();
  for (const p of pages) {
    byId.set(p.id, {
      id: p.id,
      title: p.title,
      kind: p.kind,
      position: p.position,
      parentId: p.parentId,
      space: p.space,
      archivedAt: p.archivedAt,
      canEdit: p.canEdit,
      restricted: p.restricted,
      ...(p.accessMode !== undefined ? { accessMode: p.accessMode } : {}),
      updatedAt: p.updatedAt,
      children: [],
    });
  }

  const roots: WikiTreeNode[] = [];
  for (const node of byId.values()) {
    if (rootParentId !== null) {
      if (node.id === rootParentId) {
        roots.push(node);
        continue;
      }
      if (node.parentId !== null && byId.has(node.parentId)) {
        byId.get(node.parentId)!.children.push(node);
      }
    } else if (node.parentId !== null && byId.has(node.parentId)) {
      byId.get(node.parentId)!.children.push(node);
    } else {
      roots.push(node);
    }
  }

  const sortRec = (list: WikiTreeNode[]): void => {
    list.sort((a, b) => a.position - b.position || a.id - b.id);
    for (const item of list) sortRec(item.children);
  };
  sortRec(roots);
  return roots;
}

/** Развернуть HTML-содержимое ревизии в читаемые строки для компактного diff. */
function htmlToLines(html: string): string[] {
  return html
    .replace(/<\/(p|div|h[1-6]|li|tr|blockquote|pre)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/** Простой построчный diff между двумя ревизиями (base → target). */
export function diffWikiRevisions(
  base: Pick<WikiPageRevision, 'title' | 'content'> | null,
  target: Pick<WikiPageRevision, 'title' | 'content'>,
): {
  titleChanged: boolean;
  fromTitle: string | null;
  toTitle: string;
  addedLines: string[];
  removedLines: string[];
  addedCount: number;
  removedCount: number;
} {
  const fromLines = base ? htmlToLines(base.content) : [];
  const toLines = htmlToLines(target.content);

  const fromCounts = new Map<string, number>();
  for (const line of fromLines) fromCounts.set(line, (fromCounts.get(line) ?? 0) + 1);
  const toCounts = new Map<string, number>();
  for (const line of toLines) toCounts.set(line, (toCounts.get(line) ?? 0) + 1);

  const added: string[] = [];
  const usedFrom = new Map(fromCounts);
  for (const line of toLines) {
    const left = usedFrom.get(line) ?? 0;
    if (left > 0) usedFrom.set(line, left - 1);
    else added.push(line);
  }

  const removed: string[] = [];
  const usedTo = new Map(toCounts);
  for (const line of fromLines) {
    const left = usedTo.get(line) ?? 0;
    if (left > 0) usedTo.set(line, left - 1);
    else removed.push(line);
  }

  return {
    titleChanged: base !== null && base.title !== target.title,
    fromTitle: base ? base.title : null,
    toTitle: target.title,
    addedLines: added.slice(0, MAX_DIFF_LINES),
    removedLines: removed.slice(0, MAX_DIFF_LINES),
    addedCount: added.length,
    removedCount: removed.length,
  };
}

/** Оставить в плоском списке только выбранные корневые страницы и всех их потомков. */
function filterSubtrees(pages: readonly WikiPageMeta[], seedIds: ReadonlySet<number>): WikiPageMeta[] {
  if (seedIds.size === 0) return [];
  const childrenByParent = new Map<number, number[]>();
  for (const p of pages) {
    if (p.parentId !== null) {
      const list = childrenByParent.get(p.parentId) ?? [];
      list.push(p.id);
      childrenByParent.set(p.parentId, list);
    }
  }
  const keep = new Set<number>();
  const queue = [...seedIds];
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (keep.has(id)) continue;
    keep.add(id);
    for (const childId of childrenByParent.get(id) ?? []) {
      if (!keep.has(childId)) queue.push(childId);
    }
  }
  return pages.filter((p) => keep.has(p.id));
}

/** Разбор parentId для wiki_update: null — в корень, undefined — не менять. */
function optionalNullableId(obj: Record<string, unknown>, field: string): number | null | undefined {
  if (obj[field] === undefined) return undefined;
  if (obj[field] === null) return null;
  return requireId(obj, field);
}

export const wikiTools: McpTool[] = [
  {
    name: 'wiki_search',
    description:
      'Полнотекстовый поиск (PostgreSQL FTS: search_vector, ts_rank, ts_headline + fallback для коротких запросов) '
      + 'по доступным страницам вики и базы знаний с учётом прав доступа: закрытые ветки («только администраторам» и '
      + 'доступ по списку) не раскрываются. Если указан раздел (parentId) или база знаний поддержки без прав доступа — '
      + 'возвращается ошибка доступа.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, maxLength: MAX_QUERY_LEN, description: 'Поисковый запрос' },
        space: { type: 'string', enum: [...WIKI_SEARCH_SPACES], description: 'Раздел: wiki (по умолчанию), helpdesk или all (все доступные)' },
        parentId: { type: 'integer', minimum: 1, description: 'Ограничить поиск веткой указанной папки/страницы' },
        includeArchived: { type: 'boolean', description: 'Включить архивные страницы (только для space=wiki, по умолчанию false)' },
        limit: { type: 'integer', minimum: 1, maximum: MAX_SEARCH_LIMIT, description: `Максимум результатов (по умолчанию ${DEFAULT_SEARCH_LIMIT})` },
      },
      required: ['query'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const query = requireString(obj, 'query');
      if (query.length > MAX_QUERY_LEN) {
        throw new InvalidToolArgs(t('Поисковый запрос длиннее {v0} символов', { v0: MAX_QUERY_LEN }));
      }
      const space: WikiSearchSpace = optionalEnum(obj, 'space', WIKI_SEARCH_SPACES) ?? 'wiki';
      const parentId = optionalId(obj, 'parentId');
      const includeArchived = optionalBoolean(obj, 'includeArchived') ?? false;
      const limit = optionalLimit(obj, 'limit', DEFAULT_SEARCH_LIMIT, MAX_SEARCH_LIMIT);

      // Явный отказ внешним учёткам — никогда не отдаём пустой массив вместо ошибки доступа.
      assertWikiStaff(viewer);
      const acc = await accountId();
      if (space === 'helpdesk' && !(await canReadHelpdeskKnowledge(viewer, acc))) {
        throw FORBIDDEN('Нет доступа к базе знаний поддержки');
      }

      // Если задана ветка — проверяем право на чтение самой ветки до поиска.
      let effectiveSpace: WikiSearchSpace = space;
      if (parentId !== undefined) {
        const parentFacts = await assertWikiReadable(parentId, viewer);
        if (space !== 'all' && parentFacts.space !== space) {
          throw NOT_FOUND('Раздел вики');
        }
        effectiveSpace = parentFacts.space;
      }

      const hits = await searchWikiPagesFts({
        term: query,
        viewer,
        space: effectiveSpace,
        ...(parentId !== undefined ? { parentId } : {}),
        includeArchived,
        limit,
      });

      if (hits.length === 0 && query.length >= 3) {
        void recordKbSearchMissSafe({ query, space: effectiveSpace, source: 'mcp' }, viewer);
      }

      const pages = hits.map((r) => ({
        id: r.id,
        title: r.title,
        kind: r.kind,
        parentId: r.parentId,
        space: r.space,
        matchedIn: r.matchedIn,
        ...(r.snippet ? { snippet: r.snippet } : {}),
        ...(r.rank > 0 ? { rank: r.rank } : {}),
        updatedAt: r.updatedAt,
      }));
      return { pages, count: pages.length, space };
    },
  },
  {
    name: 'wiki_get',
    description:
      'Прочитать страницу вики по id: содержимое (блоки текста и досок), метаданные, автора и время обновления. '
      + 'Соблюдает серверные права доступа (сотрудники, admin_only, списки доступа, команды поддержки).',
    inputSchema: {
      type: 'object',
      properties: {
        pageId: { type: 'integer', minimum: 1, description: 'id страницы вики' },
        space: { type: 'string', enum: [...WIKI_SPACES], description: 'Опциональная проверка раздела (wiki или helpdesk)' },
      },
      required: ['pageId'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const pageId = requireId(obj, 'pageId');
      const requestedSpace = optionalEnum(obj, 'space', WIKI_SPACES);

      const facts = await assertWikiReadable(pageId, viewer);
      if (requestedSpace !== undefined && facts.space !== requestedSpace) {
        throw NOT_FOUND('Страница вики');
      }
      const page = await getPage(pageId, viewer, facts.space);
      if (!page) throw NOT_FOUND('Страница вики');
      return page;
    },
  },
  {
    name: 'wiki_create',
    description:
      'Создать страницу или папку в вики. Содержимое (content) передаётся в HTML и очищается серверным санитайзером. '
      + 'Проверяет права на родительскую папку (списки доступа, команды поддержки) и защиту от секретов.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', minLength: 1, maxLength: MAX_TITLE_LEN, description: 'Заголовок страницы' },
        content: { type: 'string', maxLength: MAX_CONTENT_LEN, description: 'Содержимое страницы в HTML (опционально для папки)' },
        parentId: { type: 'integer', minimum: 1, description: 'id родительской папки или страницы (без него — в корень)' },
        kind: { type: 'string', enum: [...WIKI_KINDS], description: 'Тип узла: page (по умолчанию) или folder' },
        space: { type: 'string', enum: [...WIKI_SPACES], description: 'Раздел: wiki (по умолчанию) или helpdesk' },
      },
      required: ['title'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const title = requireString(obj, 'title');
      if (title.length > MAX_TITLE_LEN) {
        throw new InvalidToolArgs(t('Заголовок длиннее {v0} символов', { v0: MAX_TITLE_LEN }));
      }
      const content = optionalString(obj, 'content');
      if (content !== undefined && content.length > MAX_CONTENT_LEN) {
        throw new InvalidToolArgs(t('Содержимое длиннее {v0} символов', { v0: MAX_CONTENT_LEN }));
      }
      const parentId = optionalId(obj, 'parentId');
      const kind = optionalEnum(obj, 'kind', WIKI_KINDS) ?? 'page';
      const space = optionalEnum(obj, 'space', WIKI_SPACES);

      const blocks = content !== undefined ? [{ type: 'text' as const, html: content }] : [];
      const input = pageInputSchema.parse({
        title,
        blocks,
        ...(parentId !== undefined ? { parentId } : {}),
        kind,
        ...(space !== undefined ? { space } : {}),
      });
      return createPage(input, viewer);
    },
  },
  {
    name: 'wiki_update',
    description:
      'Обновить заголовок, HTML-содержимое или родительскую папку страницы вики с фиксацией автора правки (updated_by). '
      + 'Требует право на редактирование страницы (автор, администратор или право правки по списку доступа).',
    inputSchema: {
      type: 'object',
      properties: {
        pageId: { type: 'integer', minimum: 1, description: 'id страницы вики' },
        title: { type: 'string', minLength: 1, maxLength: MAX_TITLE_LEN, description: 'Новый заголовок' },
        content: { type: 'string', maxLength: MAX_CONTENT_LEN, description: 'Новое содержимое в HTML (сохраняет блоки досок)' },
        parentId: { type: ['integer', 'null'], minimum: 1, description: 'Новый родитель (null — перенести в корень)' },
      },
      required: ['pageId'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const pageId = requireId(obj, 'pageId');
      const titleRaw = optionalString(obj, 'title');
      const title = titleRaw !== undefined ? titleRaw.trim() : undefined;
      if (titleRaw !== undefined && !title) {
        throw new InvalidToolArgs('Поле "title" не может быть пустой строкой');
      }
      if (title !== undefined && title.length > MAX_TITLE_LEN) {
        throw new InvalidToolArgs(t('Заголовок длиннее {v0} символов', { v0: MAX_TITLE_LEN }));
      }
      const content = optionalString(obj, 'content');
      if (content !== undefined && content.length > MAX_CONTENT_LEN) {
        throw new InvalidToolArgs(t('Содержимое длиннее {v0} символов', { v0: MAX_CONTENT_LEN }));
      }
      const parentId = optionalNullableId(obj, 'parentId');

      if (title === undefined && content === undefined && parentId === undefined) {
        throw new InvalidToolArgs('Укажите хотя бы одно поле для обновления: title, content или parentId');
      }

      // Явная проверка права редактирования до транзакции (как в HTTP PATCH /dev/wiki/:id).
      await assertWikiEditable(pageId, viewer);

      const patch = pagePatchSchema.parse({
        ...(title !== undefined ? { title } : {}),
        ...(content !== undefined ? { html: content } : {}),
        ...(parentId !== undefined ? { parentId } : {}),
      });
      const updated = await patchPage(pageId, patch, viewer);
      if (!updated) throw NOT_FOUND('Страница вики');
      return { ok: true, pageId, updatedAt: updated.updatedAt, updatedBy: viewer.userId };
    },
  },
  {
    name: 'wiki_tree',
    description:
      'Иерархия (дерево) страниц и папок вики или базы знаний с позициями, правами редактирования и вложенностью. '
      + 'Поддерживает фильтр по разделу (space), проекту (projectId), ветке (parentId) и архиву.',
    inputSchema: {
      type: 'object',
      properties: {
        space: { type: 'string', enum: [...WIKI_SPACES], description: 'Пространство: wiki (по умолчанию) или helpdesk' },
        projectId: { type: 'integer', minimum: 1, description: 'Показать ветки, привязанные к указанному проекту' },
        parentId: { type: 'integer', minimum: 1, description: 'Показать поддерево от указанной папки/страницы' },
        includeArchived: { type: 'boolean', description: 'Включить архивные страницы (только для space=wiki, по умолчанию false)' },
      },
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args ?? {});
      const space: WikiSpace = optionalEnum(obj, 'space', WIKI_SPACES) ?? 'wiki';
      const projectId = optionalId(obj, 'projectId');
      const parentId = optionalId(obj, 'parentId');
      const includeArchived = optionalBoolean(obj, 'includeArchived') ?? false;

      if (projectId !== undefined) {
        await assertProjectAccess(projectId, viewer);
      }
      if (parentId !== undefined) {
        const facts = await assertWikiReadable(parentId, viewer);
        if (facts.space !== space) throw NOT_FOUND('Раздел вики');
      }

      let pages = await listPages(viewer, space);
      if (!(includeArchived && space === 'wiki')) {
        pages = pages.filter((p) => p.archivedAt === null);
      }

      if (projectId !== undefined) {
        const acc = await accountId();
        const { rows } = await pool.query<{ id: number | string }>(
          `SELECT DISTINCT p.id
             FROM dev_wiki_pages p
            WHERE p.account_id = $1 AND p.space = $3 AND (
              EXISTS (SELECT 1 FROM dev_wiki_links k
                       WHERE k.account_id = $1 AND k.from_page_id = p.id AND k.to_record_id = $2)
              OR (p.parent_id IS NULL AND lower(btrim(p.title)) = (
                    SELECT lower(btrim(title)) FROM records WHERE id = $2 AND account_id = $1
                  ))
            )`,
          [acc, projectId, space],
        );
        const seeds = new Set(rows.map((r) => Number(r.id)));
        pages = filterSubtrees(pages, seeds);
      }

      if (parentId !== undefined) {
        pages = filterSubtrees(pages, new Set([parentId]));
      }

      const tree = buildWikiTree(pages, parentId ?? null);
      return {
        space,
        ...(projectId !== undefined ? { projectId } : {}),
        ...(parentId !== undefined ? { parentId } : {}),
        count: pages.length,
        tree,
      };
    },
  },
  {
    name: 'wiki_move_page',
    description:
      'Переместить страницу или папку вики в другого родителя (или в корень: parentId=null) и задать позицию среди соседей (beforeId). '
      + 'Проверяет права редактирования страницы, видимость целевого родителя и защиту от циклов.',
    inputSchema: {
      type: 'object',
      properties: {
        pageId: { type: 'integer', minimum: 1, description: 'id перемещаемой страницы или папки' },
        parentId: { type: ['integer', 'null'], minimum: 1, description: 'id нового родителя (null — в корень пространства)' },
        beforeId: { type: ['integer', 'null'], minimum: 1, description: 'id соседа, перед которым встать (null или не указывать — в конец)' },
      },
      required: ['pageId', 'parentId'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const pageId = requireId(obj, 'pageId');
      if (!('parentId' in obj) || obj.parentId === undefined) {
        throw new InvalidToolArgs('Поле "parentId" обязательно (id родителя или null для корня)', {
          code: 'missing_field',
          missing: ['parentId'],
          hint: 'Передайте id целевой папки/страницы или null, чтобы переместить в корень.',
        });
      }
      const parentId = obj.parentId === null ? null : requireId(obj, 'parentId');
      const beforeId = optionalNullableId(obj, 'beforeId');

      const move = pageMoveSchema.parse({
        parentId,
        ...(beforeId !== undefined ? { beforeId } : {}),
      });
      const ok = await movePage(pageId, move, viewer);
      if (!ok) throw NOT_FOUND('Страница вики');
      return { ok: true, pageId, parentId, beforeId: beforeId ?? null };
    },
  },
  {
    name: 'wiki_archive_page',
    description:
      'Архивировать страницу вики вместе с её подстраницами (archived=true по умолчанию) или вернуть из архива (archived=false). '
      + 'Требует право редактирования на всю ветку.',
    inputSchema: {
      type: 'object',
      properties: {
        pageId: { type: 'integer', minimum: 1, description: 'id страницы или папки вики' },
        archived: { type: 'boolean', description: 'true — убрать в архив (по умолчанию), false — восстановить из архива' },
      },
      required: ['pageId'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const pageId = requireId(obj, 'pageId');
      const archived = optionalBoolean(obj, 'archived') ?? true;

      const pages = await setArchived(pageId, archived, viewer);
      if (!pages) throw NOT_FOUND('Страница вики');
      return { ok: true, pageId, archived, pages };
    },
  },
  {
    name: 'wiki_revisions',
    description:
      'История версий страницы вики (от новых к старым). Если передать revisionId — возвращает полное содержимое ревизии '
      + 'и построчный diff с предыдущей версией (или с compareToRevisionId).',
    inputSchema: {
      type: 'object',
      properties: {
        pageId: { type: 'integer', minimum: 1, description: 'id страницы вики' },
        revisionId: { type: 'integer', minimum: 1, description: 'id конкретной ревизии для полного чтения и diff' },
        compareToRevisionId: { type: 'integer', minimum: 1, description: 'id базовой ревизии для сравнения (если указан revisionId)' },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: MAX_REVISIONS_LIMIT,
          description: `Максимум записей в списке истории (по умолчанию ${DEFAULT_REVISIONS_LIMIT})`,
        },
      },
      required: ['pageId'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const pageId = requireId(obj, 'pageId');
      const revisionId = optionalId(obj, 'revisionId');
      const compareToRevisionId = optionalId(obj, 'compareToRevisionId');
      const limit = optionalLimit(obj, 'limit', DEFAULT_REVISIONS_LIMIT, MAX_REVISIONS_LIMIT);

      const revisions = await listPageRevisions(pageId, viewer);

      if (revisionId !== undefined) {
        const idx = revisions.findIndex((r) => r.id === revisionId);
        if (idx === -1) throw NOT_FOUND('Ревизия вики');
        const target = revisions[idx]!;
        let base: WikiPageRevision | null = null;
        if (compareToRevisionId !== undefined) {
          base = revisions.find((r) => r.id === compareToRevisionId) ?? null;
          if (!base) throw NOT_FOUND('Ревизия для сравнения');
        } else {
          base = revisions[idx + 1] ?? null;
        }
        return {
          pageId,
          revision: target,
          comparedTo: base ? { id: base.id, title: base.title, editedByName: base.editedByName, createdAt: base.createdAt } : null,
          diff: diffWikiRevisions(base, target),
        };
      }

      const items = revisions.slice(0, limit).map((r) => ({
        id: r.id,
        title: r.title,
        editedBy: r.editedBy,
        editedByName: r.editedByName,
        createdAt: r.createdAt,
        contentLength: r.content.length,
      }));
      return { pageId, total: revisions.length, revisions: items };
    },
  },
  {
    name: 'wiki_restore_revision',
    description:
      'Откатить страницу вики к выбранной ревизии из истории (текущее состояние предварительно сохраняется новой ревизией). '
      + 'Требует право редактирования страницы. Поддерживает dry_run=true для предпросмотра.',
    inputSchema: {
      type: 'object',
      properties: {
        pageId: { type: 'integer', minimum: 1, description: 'id страницы вики' },
        revisionId: { type: 'integer', minimum: 1, description: 'id ревизии из wiki_revisions' },
        dry_run: { type: 'boolean', description: 'true — показать diff отката без изменений (по умолчанию false)' },
      },
      required: ['pageId', 'revisionId'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const pageId = requireId(obj, 'pageId');
      const revisionId = requireId(obj, 'revisionId');
      const dryRun = optionalBoolean(obj, 'dry_run') ?? false;

      if (dryRun) {
        const facts = await assertWikiEditable(pageId, viewer);
        const [revisions, current] = await Promise.all([
          listPageRevisions(pageId, viewer),
          getPage(pageId, viewer, facts.space),
        ]);
        const target = revisions.find((r) => r.id === revisionId);
        if (!target) throw NOT_FOUND('Ревизия вики');
        const currentHtml = current
          ? current.blocks.filter((b): b is { type: 'text'; html: string } => b.type === 'text').map((b) => b.html).join('')
          : '';
        return {
          dryRun: true,
          pageId,
          revisionId,
          currentTitle: current?.title ?? null,
          restoreTitle: target.title,
          revisionCreatedAt: target.createdAt,
          diff: diffWikiRevisions(current ? { title: current.title, content: currentHtml } : null, target),
        };
      }

      const page = await restorePageRevision(pageId, revisionId, viewer);
      if (!page) throw NOT_FOUND('Ревизия вики');
      return { ok: true, page };
    },
  },
  {
    name: 'wiki_comments',
    description:
      'Получить список комментариев к странице вики (в хронологическом порядке). '
      + 'Доступно всем сотрудникам с правом чтения страницы.',
    inputSchema: {
      type: 'object',
      properties: {
        pageId: { type: 'integer', minimum: 1, description: 'id страницы вики' },
      },
      required: ['pageId'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const pageId = requireId(obj, 'pageId');
      const comments = await listWikiComments(pageId, viewer);
      return { pageId, comments, count: comments.length };
    },
  },
  {
    name: 'wiki_add_comment',
    description:
      'Добавить комментарий к странице вики. Доступно любому сотруднику с правом чтения страницы; '
      + 'проверяет ограничение длины, частоту и отсутствие секретов в тексте.',
    inputSchema: {
      type: 'object',
      properties: {
        pageId: { type: 'integer', minimum: 1, description: 'id страницы вики' },
        text: { type: 'string', minLength: 1, maxLength: WIKI_COMMENT_MAX, description: 'Текст комментария (простой текст без HTML)' },
      },
      required: ['pageId', 'text'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      const obj = asObject(args);
      const pageId = requireId(obj, 'pageId');
      const text = requireString(obj, 'text');
      const input = wikiCommentInputSchema.parse({ text });
      const comment = await addWikiComment(pageId, input, viewer);
      return { comment };
    },
  },
];
