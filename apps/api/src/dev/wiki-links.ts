/**
 * Связи базы знаний: [[links]], ссылки на статьи, упоминания записей и обратные ссылки (GitLab #306).
 *
 * Автоматические связи (`kind = 'wiki_link' | 'mention'`) пересчитываются при
 * сохранении страницы в одной транзакции с записью `blocks`. Ручные привязки
 * (`kind = 'manual'`, добавленные из карточки записи) сохраняются и не
 * затираются при редактировании текста статьи.
 *
 * Обратные ссылки и упоминания фильтруются по тем же правилам видимости, что и
 * чтение вики (`wikiVisibleSql` + `helpdeskTeamAccessSql`), и исключают архивные
 * страницы, чтобы не раскрывать существование закрытых статей.
 */
import { z } from 'zod';
import { t } from '@avateam/shared';
import { pool, type Db } from '../db.js';
import { accountId } from '../metamodel.js';
import { decodeHtmlEntities } from '../html-entities.js';
import { helpdeskTeamAccessSql } from '../helpdesk/knowledge-access.js';
import { assertMayHandleTicket } from '../helpdesk/rights.js';
import { can } from '../permissions.js';
import { isManagerRole } from '../record-rights.js';
import { assertMayChangeTask, recordVisibleTo, type Viewer } from '../records.js';
import { assertWikiReadable, assertWikiStaff, wikiVisibleSql } from './wiki-access.js';
import type { WikiSpace } from './wiki-rights.js';
import type { WikiBlockInput } from './wiki.js';

export type WikiLinkKind = 'wiki_link' | 'mention' | 'manual';

export interface ExtractedWikiReferences {
  /** Заголовки страниц из [[Page Title]] (дедупликация без учёта регистра). */
  pageTitles: string[];
  /** Явные id страниц из ссылок `#view=dev&wiki=<id>` / `article=<id>`. */
  pageIds: number[];
  /** id записей из `#<id>`, `data-record-id="<id>"`, `recordMention`. */
  recordIds: number[];
}

export interface WikiBacklink {
  pageId: number;
  title: string;
  kind: 'page' | 'folder';
  space: WikiSpace;
  linkKind: WikiLinkKind;
  updatedAt: string;
}

export const manualWikiMentionSchema = z.object({
  pageId: z.number().int().positive().safe(),
});

const MAX_TITLE_LENGTH = 200;

function toPositiveSafeInt(raw: string | undefined): number | null {
  if (!raw) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function stripTagsToPlainText(html: string): string {
  const withBreaks = html
    .replace(/<\/(p|div|li|blockquote|pre|h[1-6]|tr)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  return withBreaks.replace(/&[#a-z0-9]+;/gi, (m) => decodeHtmlEntities(m));
}

/**
 * Извлечь из текста или массива блоков страницы:
 *  - `[[Page Title]]` (поддерживается и `[[Page Title|Подпись]]`),
 *  - ссылки на страницы `#view=dev&wiki=<id>`, `wiki=<id>`, `article=<id>`,
 *  - ссылки на записи `#<id>`, `data-record-id="<id>"`, `data-mention="record" data-id="<id>"`.
 */
export function extractWikiReferences(
  textOrBlocks: string | readonly WikiBlockInput[],
): ExtractedWikiReferences {
  const htmlParts: string[] = [];
  if (typeof textOrBlocks === 'string') {
    htmlParts.push(textOrBlocks);
  } else if (Array.isArray(textOrBlocks)) {
    for (const block of textOrBlocks) {
      if (block && block.type === 'text' && typeof block.html === 'string') {
        htmlParts.push(block.html);
      }
    }
  }

  const rawHtml = htmlParts.join('\n');
  if (!rawHtml.trim()) {
    return { pageTitles: [], pageIds: [], recordIds: [] };
  }

  const pageTitlesByLower = new Map<string, string>();
  const pageIdSet = new Set<number>();
  const recordIdSet = new Set<number>();

  // 1. HTML-атрибуты: Tiptap recordMention (<span data-mention="record" data-id="123">) и data-record-id="123".
  const mentionTagRe = /<(span|a)\b([^>]*)>/gi;
  for (const match of rawHtml.matchAll(mentionTagRe)) {
    const attrs = match[2] ?? '';
    const mentionKind = /\bdata-mention=["']([^"']+)["']/i.exec(attrs)?.[1]?.toLowerCase();
    if (mentionKind === 'record') {
      const id = toPositiveSafeInt(/\bdata-id=["'](\d+)["']/i.exec(attrs)?.[1]);
      if (id != null) recordIdSet.add(id);
    }
  }

  const dataRecordIdRe = /\bdata-record-id=["'](\d+)["']/gi;
  for (const match of rawHtml.matchAll(dataRecordIdRe)) {
    const id = toPositiveSafeInt(match[1]);
    if (id != null) recordIdSet.add(id);
  }

  // 2. Ссылки на страницы вики/БЗ: #view=dev&wiki=<id>, #view=knowledge&article=<id>, wiki=<id>, article=<id>.
  const decodedAmpHtml = rawHtml.replace(/&amp;/gi, '&');
  const pageLinkRe = /(?:^|[\s"'?#&(/])(?:wiki|article)=(\d{1,12})(?!\d)/gi;
  for (const match of decodedAmpHtml.matchAll(pageLinkRe)) {
    const id = toPositiveSafeInt(match[1]);
    if (id != null) pageIdSet.add(id);
  }

  // 3. Текстовый проход (без HTML-тегов и декодированными сущностями — чтобы не ловить &#160; и CSS #112233).
  const plainText = stripTagsToPlainText(rawHtml);

  const wikiLinkRe = /\[\[([^\]|\n]+?)(?:\|[^\]\n]*)?\]\]/g;
  for (const match of plainText.matchAll(wikiLinkRe)) {
    const title = (match[1] ?? '').replace(/\s+/g, ' ').trim();
    if (!title || title.length > MAX_TITLE_LENGTH) continue;
    const key = title.toLowerCase();
    if (!pageTitlesByLower.has(key)) {
      pageTitlesByLower.set(key, title);
    }
  }

  const hashRecordRe = /(^|[\s(«"'[;,.:!?—–-])#(\d{1,12})(?![0-9a-zA-Zа-яА-ЯёЁ_])/g;
  for (const match of plainText.matchAll(hashRecordRe)) {
    const id = toPositiveSafeInt(match[2]);
    if (id != null) recordIdSet.add(id);
  }

  return {
    pageTitles: [...pageTitlesByLower.values()],
    pageIds: [...pageIdSet],
    recordIds: [...recordIdSet],
  };
}

/**
 * Синхронизировать автоматические связи страницы (`wiki_link` и `mention`),
 * сохраняя ручные связи (`kind = 'manual'`).
 */
export async function syncWikiLinks(
  client: Db,
  acc: number,
  fromPageId: number,
  blocks: readonly WikiBlockInput[],
  opts?: { isNew?: boolean },
): Promise<void> {
  const refs = extractWikiReferences(blocks);
  const targetPageIds = refs.pageIds.filter((id) => id !== fromPageId);
  const lowerTitles = refs.pageTitles.map((t) => t.toLowerCase());
  const hasPageRefs = targetPageIds.length > 0 || lowerTitles.length > 0;
  const hasRecordRefs = refs.recordIds.length > 0;

  if (opts?.isNew && !hasPageRefs && !hasRecordRefs) {
    return;
  }

  if (!opts?.isNew) {
    await client.query(
      `DELETE FROM dev_wiki_links
        WHERE account_id = $1
          AND from_page_id = $2
          AND kind IN ('wiki_link', 'mention')`,
      [acc, fromPageId],
    );
  }

  if (hasPageRefs) {
    await client.query(
      `INSERT INTO dev_wiki_links (account_id, from_page_id, to_page_id, kind)
       SELECT DISTINCT $1::bigint, $2::bigint, p.id, 'wiki_link'
         FROM dev_wiki_pages p
        WHERE p.account_id = $1::bigint
          AND p.id <> $2::bigint
          AND (
            p.id = ANY($3::bigint[])
            OR translate(
                 lower(btrim(p.title)),
                 'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ',
                 'абвгдеёжзийклмнопрстуфхцчшщъыьэюя'
               ) = ANY($4::text[])
          )
       ON CONFLICT DO NOTHING`,
      [acc, fromPageId, targetPageIds, lowerTitles],
    );
  }

  if (hasRecordRefs) {
    await client.query(
      `INSERT INTO dev_wiki_links (account_id, from_page_id, to_record_id, kind)
       SELECT DISTINCT $1::bigint, $2::bigint, r.id, 'mention'
         FROM records r
        WHERE r.account_id = $1::bigint
          AND r.deleted_at IS NULL
          AND r.id = ANY($3::bigint[])
       ON CONFLICT DO NOTHING`,
      [acc, fromPageId, refs.recordIds],
    );
  }
}

interface BacklinkRow {
  pageId: number | string;
  title: string;
  kind: string;
  space: string;
  linkKind: string;
  updatedAt: string | Date;
}

function mapBacklinkRows(rows: BacklinkRow[]): WikiBacklink[] {
  return rows
    .map((r): WikiBacklink => ({
      pageId: Number(r.pageId),
      title: String(r.title),
      kind: r.kind === 'folder' ? 'folder' : 'page',
      space: r.space === 'helpdesk' ? 'helpdesk' : 'wiki',
      linkKind: r.linkKind === 'wiki_link' || r.linkKind === 'manual' ? r.linkKind : 'mention',
      updatedAt: new Date(r.updatedAt).toISOString(),
    }))
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || b.pageId - a.pageId);
}

/** Входящие ссылки на страницу вики: какие неархивные доступные статьи на неё ссылаются. */
export async function listPageBacklinks(pageId: number, viewer: Viewer): Promise<WikiBacklink[]> {
  await assertWikiReadable(pageId, viewer);
  const acc = await accountId();
  const checkTeam = !isManagerRole(viewer.role);
  const spaceAccess = checkTeam ? `(p.space = 'wiki' OR ${helpdeskTeamAccessSql('$1', '$3')})` : 'TRUE';
  const { rows } = await pool.query<BacklinkRow>(
    `SELECT DISTINCT ON (p.id)
            p.id AS "pageId",
            p.title,
            p.kind,
            p.space,
            l.kind AS "linkKind",
            p.updated_at AS "updatedAt"
       FROM dev_wiki_links l
       JOIN dev_wiki_pages p ON p.id = l.from_page_id AND p.account_id = l.account_id
      WHERE l.account_id = $1
        AND l.to_page_id = $2
        AND p.archived_at IS NULL
        AND ${wikiVisibleSql('p.id', '$1', viewer)}
        AND ${spaceAccess}
      ORDER BY p.id, (l.kind = 'manual') DESC, l.created_at DESC`,
    [acc, pageId, ...(checkTeam ? [viewer.userId] : [])],
  );
  return mapBacklinkRows(rows);
}

/** В каких доступных статьях вики упомянута или привязана запись («Упомянуто в статьях»). */
export async function listRecordWikiMentions(recordId: number, viewer: Viewer): Promise<WikiBacklink[]> {
  if (!(await recordVisibleTo(recordId, viewer))) {
    throw Object.assign(new Error('Запись не найдена'), { status: 404 });
  }
  if (!viewer.isStaff) return [];
  const acc = await accountId();
  const checkTeam = !isManagerRole(viewer.role);
  const spaceAccess = checkTeam ? `(p.space = 'wiki' OR ${helpdeskTeamAccessSql('$1', '$3')})` : 'TRUE';
  const { rows } = await pool.query<BacklinkRow>(
    `SELECT DISTINCT ON (p.id)
            p.id AS "pageId",
            p.title,
            p.kind,
            p.space,
            l.kind AS "linkKind",
            p.updated_at AS "updatedAt"
       FROM dev_wiki_links l
       JOIN dev_wiki_pages p ON p.id = l.from_page_id AND p.account_id = l.account_id
      WHERE l.account_id = $1
        AND l.to_record_id = $2
        AND p.archived_at IS NULL
        AND ${wikiVisibleSql('p.id', '$1', viewer)}
        AND ${spaceAccess}
      ORDER BY p.id, (l.kind = 'manual') DESC, l.created_at DESC`,
    [acc, recordId, ...(checkTeam ? [viewer.userId] : [])],
  );
  return mapBacklinkRows(rows);
}

/** Проверка права редактирования записи перед изменением ручных привязок вики (#520). */
async function assertCanEditRecordForWikiLink(recordId: number, viewer: Viewer): Promise<number> {
  if (!(await recordVisibleTo(recordId, viewer))) {
    throw Object.assign(new Error('Запись не найдена'), { status: 404 });
  }
  const acc = await accountId();
  const typeRow = (await pool.query<{ key: string }>(
    `SELECT ot.key
       FROM records r JOIN object_types ot ON ot.id = r.object_type_id
      WHERE r.id = $1 AND r.account_id = $2 AND r.deleted_at IS NULL`,
    [recordId, acc],
  )).rows[0];
  if (!typeRow) {
    throw Object.assign(new Error('Запись не найдена'), { status: 404 });
  }
  if (!(await can(typeRow.key, viewer.role, 'edit'))) {
    throw Object.assign(new Error(t('Недостаточно прав: редактирование записей этого типа запрещено')), { status: 403 });
  }
  await assertMayChangeTask(recordId, viewer.userId);
  await assertMayHandleTicket(recordId, { userId: viewer.userId, role: viewer.role });
  return acc;
}

/** Привязать статью вики к записи вручную (`kind = 'manual'`). */
export async function addManualRecordWikiLink(
  recordId: number,
  pageId: number,
  viewer: Viewer,
): Promise<WikiBacklink> {
  assertWikiStaff(viewer);
  const acc = await assertCanEditRecordForWikiLink(recordId, viewer);
  await assertWikiReadable(pageId, viewer);

  await pool.query(
    `INSERT INTO dev_wiki_links (account_id, from_page_id, to_record_id, kind)
     VALUES ($1, $2, $3, 'manual')
     ON CONFLICT (account_id, from_page_id, to_record_id, kind)
     WHERE to_record_id IS NOT NULL
     DO NOTHING`,
    [acc, pageId, recordId],
  );

  const row = (await pool.query<BacklinkRow>(
    `SELECT id AS "pageId", title, kind, space, 'manual'::text AS "linkKind", updated_at AS "updatedAt"
       FROM dev_wiki_pages
      WHERE id = $1 AND account_id = $2`,
    [pageId, acc],
  )).rows[0];
  if (!row) {
    throw Object.assign(new Error('Страница не найдена'), { status: 404 });
  }
  return mapBacklinkRows([row])[0]!;
}

/** Удалить ручную привязку статьи вики к записи (`kind = 'manual'`). Автоматические упоминания не трогает. */
export async function removeManualRecordWikiLink(
  recordId: number,
  pageId: number,
  viewer: Viewer,
): Promise<boolean> {
  assertWikiStaff(viewer);
  const acc = await assertCanEditRecordForWikiLink(recordId, viewer);
  await assertWikiReadable(pageId, viewer);

  const res = await pool.query(
    `DELETE FROM dev_wiki_links
      WHERE account_id = $1
        AND from_page_id = $2
        AND to_record_id = $3
        AND kind = 'manual'`,
    [acc, pageId, recordId],
  );
  return (res.rowCount ?? 0) > 0;
}
