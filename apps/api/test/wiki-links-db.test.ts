import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { createPage, patchPage, updatePage } from '../src/dev/wiki.js';
import {
  addManualRecordWikiLink,
  listPageBacklinks,
  listRecordWikiMentions,
  syncWikiLinks,
} from '../src/dev/wiki-links.js';
import type { Viewer } from '../src/records.js';
import { createTestTask, testActorId } from './task-fixture.js';

/**
 * Реальный PostgreSQL интеграционный тест для связей вики (GitLab #306):
 * проверяет, что сохранение страницы с [[Page Title]] и #<recordId> не падает
 * с ошибкой 42P08 (inconsistent types deduced for parameter $1) и корректно
 * заполняет обратные ссылки и упоминания записей.
 */
const SLOW = { timeout: 60_000 };
const MARK = `WIKILINK-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

let viewer: Viewer;
let acc = 0;
let sourcePageId = 0;
let targetPageId = 0;
let taskRecordId = 0;
let targetTitle = '';

beforeAll(async () => {
  const actorId = await testActorId();
  viewer = { userId: actorId, role: 'owner', isStaff: true };
  acc = await accountId();

  targetTitle = `${MARK} Целевая страница`;
  const target = await createPage(
    { title: targetTitle, blocks: [{ type: 'text', html: '<p>Целевой текст</p>' }] },
    viewer,
  );
  targetPageId = Number(target.id);

  const source = await createPage(
    { title: `${MARK} Исходная страница`, blocks: [{ type: 'text', html: '<p>Начальный текст</p>' }] },
    viewer,
  );
  sourcePageId = Number(source.id);

  const task = (await createTestTask(`${MARK} Задача`)) as { id: number };
  taskRecordId = Number(task.id);
}, SLOW.timeout);

afterAll(async () => {
  const pageIds = [sourcePageId, targetPageId].filter((id) => id > 0);
  if (pageIds.length > 0) {
    await pool.query('DELETE FROM dev_wiki_pages WHERE id = ANY($1::bigint[])', [pageIds]);
  }
  if (taskRecordId > 0) {
    await pool.query('DELETE FROM records WHERE id = $1', [taskRecordId]);
  }
}, SLOW.timeout);

describe('wiki-links (real Postgres, GitLab #306)', () => {
  it('updatePage с [[Target]] и #<recordId> сохраняет связи без ошибки 42P08 и отдаёт их в backlinks/mentions', SLOW, async () => {
    const ok = await updatePage(
      sourcePageId,
      {
        title: `${MARK} Исходная страница`,
        blocks: [
          {
            type: 'text',
            html: `<p>Смотри [[${targetTitle}]] и задачу #${taskRecordId} в работе.</p>`,
          },
        ],
      },
      viewer,
    );
    expect(ok).toBe(true);

    const backlinks = await listPageBacklinks(targetPageId, viewer);
    expect(backlinks.some((b) => b.pageId === sourcePageId && b.linkKind === 'wiki_link')).toBe(true);

    const mentions = await listRecordWikiMentions(taskRecordId, viewer);
    expect(mentions.some((m) => m.pageId === sourcePageId && m.linkKind === 'mention')).toBe(true);
  });

  it('patchPage и прямой syncWikiLinks пересчитывают автоматические связи и сохраняют ручные', SLOW, async () => {
    await addManualRecordWikiLink(taskRecordId, targetPageId, viewer);

    const patched = await patchPage(
      sourcePageId,
      { html: `<p>Только ссылка на [[${targetTitle}|подпись]] без номера задачи.</p>` },
      viewer,
    );
    expect(patched).not.toBeNull();

    const backlinks = await listPageBacklinks(targetPageId, viewer);
    expect(backlinks.some((b) => b.pageId === sourcePageId && b.linkKind === 'wiki_link')).toBe(true);

    const mentionsAfterPatch = await listRecordWikiMentions(taskRecordId, viewer);
    expect(mentionsAfterPatch.some((m) => m.pageId === sourcePageId)).toBe(false);
    expect(mentionsAfterPatch.some((m) => m.pageId === targetPageId && m.linkKind === 'manual')).toBe(true);

    // Прямой вызов syncWikiLinks восстанавливает mention по #ID и ссылку по wiki=<id>
    await syncWikiLinks(pool, acc, sourcePageId, [
      { type: 'text', html: `<p>Повторно: #view=dev&amp;wiki=${targetPageId} и #${taskRecordId}</p>` },
    ]);

    const mentionsAfterSync = await listRecordWikiMentions(taskRecordId, viewer);
    expect(mentionsAfterSync.some((m) => m.pageId === sourcePageId && m.linkKind === 'mention')).toBe(true);
    expect(mentionsAfterSync.some((m) => m.pageId === targetPageId && m.linkKind === 'manual')).toBe(true);
  });
});
