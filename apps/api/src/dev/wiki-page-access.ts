/*
 * Настройка доступа к странице и папке вики (GitLab #194, жучки №238, №243).
 *
 * Правила — wiki-rights.ts (кто читает, правит и раздаёт доступ), запросы
 * видимости — wiki-access.ts. Здесь только чтение и запись самого списка:
 * режим страницы (все сотрудники или только выбранные) и строки «кому что».
 */
import { z } from 'zod';
import { pool, tx } from '../db.js';
import { accountId } from '../metamodel.js';
import type { Viewer } from '../records.js';
import type { Verdict } from '../record-rights.js';
import { boundedArray } from '../security/bounded-array.js';
import { assertWikiReadable, assertWikiStaff, wikiFactsForViewer } from './wiki-access.js';
import { wikiAccessManageVerdict } from './wiki-rights.js';

/** Больше строк в одном списке — уже не список, а повод завести команду. */
const MAX_GRANTS = 200;

const id = z.number().int().positive().safe();
const grantSchema = z.object({
  userId: id.optional(),
  teamId: id.optional(),
  level: z.enum(['view', 'edit']),
}).refine((g) => (g.userId == null) !== (g.teamId == null), { message: 'У строки доступа — либо сотрудник, либо команда' });

export const wikiAccessInputSchema = z.object({
  mode: z.enum(['all', 'restricted']),
  grants: boundedArray(grantSchema, MAX_GRANTS),
});
export type WikiAccessInput = z.infer<typeof wikiAccessInputSchema>;

export interface WikiAccessGrant {
  kind: 'user' | 'team';
  id: number;
  name: string;
  level: 'view' | 'edit';
}

export interface WikiAccess {
  mode: 'all' | 'restricted';
  owner: { id: number; name: string } | null;
  grants: WikiAccessGrant[];
  /** Ближайшая папка выше, закрытая списком: её список действует и здесь. */
  inheritedFrom: { id: number; title: string } | null;
  canManage: boolean;
}

function throwUnless(verdict: Verdict): void {
  if (!verdict.ok) throw Object.assign(new Error(verdict.error), { status: verdict.status });
}

/** Имя для показа: «Имя Фамилия», а если пусто — логин. Таблица users под псевдонимом u. */
export const USER_NAME = `COALESCE(NULLIF(btrim(COALESCE(u.name, '') || ' ' || COALESCE(u.surname, '')), ''), u.login)`;

/** Одна строка на получателя: повтор в запросе не должен упасть на уникальном индексе. */
export function normalizeGrants(grants: WikiAccessInput['grants']): WikiAccessInput['grants'] {
  const best = new Map<string, WikiAccessInput['grants'][number]>();
  for (const g of grants) {
    const key = g.userId != null ? `u${g.userId}` : `t${g.teamId}`;
    const prev = best.get(key);
    // Из двух строк на одного получателя остаётся более широкая.
    if (!prev || (prev.level === 'view' && g.level === 'edit')) best.set(key, g);
  }
  return [...best.values()];
}

export async function getWikiAccess(pageId: number, viewer: Viewer): Promise<WikiAccess> {
  const facts = await assertWikiReadable(pageId, viewer);
  const acc = await accountId();
  const page = (await pool.query(
    `SELECT p.access_mode AS mode, p.created_by AS "ownerId", ${USER_NAME} AS "ownerName"
       FROM dev_wiki_pages p LEFT JOIN users u ON u.id = p.created_by
      WHERE p.id = $1 AND p.account_id = $2`,
    [pageId, acc]
  )).rows[0] as { mode: 'all' | 'restricted'; ownerId: number | null; ownerName: string | null };
  const grants = (await pool.query(
    `SELECT CASE WHEN g.user_id IS NOT NULL THEN 'user' ELSE 'team' END AS kind,
            COALESCE(g.user_id, g.team_id) AS id,
            COALESCE(${USER_NAME}, t.name) AS name, g.level
       FROM dev_wiki_access g
       LEFT JOIN users u ON u.id = g.user_id
       LEFT JOIN teams t ON t.id = g.team_id
      WHERE g.page_id = $1 AND g.account_id = $2
      ORDER BY kind DESC, name, id`,
    [pageId, acc]
  )).rows as WikiAccessGrant[];
  const above = (await pool.query(
    `WITH RECURSIVE up AS (
       SELECT parent_id AS id, ARRAY[id] AS path, 1 AS depth FROM dev_wiki_pages WHERE id = $1 AND account_id = $2
       UNION ALL
       SELECT p.parent_id, up.path || p.id, up.depth + 1 FROM dev_wiki_pages p JOIN up ON p.id = up.id
        WHERE p.account_id = $2 AND NOT p.id = ANY(up.path)
     )
     SELECT a.id, a.title FROM up JOIN dev_wiki_pages a ON a.id = up.id
      WHERE a.account_id = $2 AND a.access_mode = 'restricted'
      ORDER BY up.depth LIMIT 1`,
    [pageId, acc]
  )).rows[0] as { id: number; title: string } | undefined;
  return {
    mode: page.mode,
    owner: page.ownerId == null ? null : { id: Number(page.ownerId), name: page.ownerName ?? `Пользователь ${page.ownerId}` },
    grants: grants.map((g) => ({ ...g, id: Number(g.id) })),
    inheritedFrom: above ? { id: Number(above.id), title: above.title } : null,
    canManage: wikiAccessManageVerdict(viewer, facts).ok,
  };
}

/**
 * Записать режим и список целиком. Получатели — сотрудники и команды этого
 * аккаунта: клиентской учётке доступ к вики не выдаётся вовсе, чужой id — 400.
 */
export async function setWikiAccess(pageId: number, input: WikiAccessInput, viewer: Viewer): Promise<WikiAccess> {
  assertWikiStaff(viewer);
  const acc = await accountId();
  const grants = normalizeGrants(input.grants);
  await tx(async (client) => {
    // Замок строки: встречная настройка доступа не перемешает два списка.
    await client.query('SELECT id FROM dev_wiki_pages WHERE id = $1 AND account_id = $2 FOR UPDATE', [pageId, acc]);
    throwUnless(wikiAccessManageVerdict(viewer, await wikiFactsForViewer(pageId, acc, viewer, client)));

    const userIds = grants.flatMap((g) => (g.userId != null ? [g.userId] : []));
    const teamIds = grants.flatMap((g) => (g.teamId != null ? [g.teamId] : []));
    const okUsers = (await client.query(
      `SELECT count(*)::int AS n FROM users WHERE id = ANY($1::bigint[]) AND account_id = $2 AND is_staff`,
      [userIds, acc]
    )).rows[0].n as number;
    if (okUsers !== userIds.length) {
      throw Object.assign(new Error('В списке есть человек не из сотрудников аккаунта — обновите список'), { status: 400 });
    }
    const okTeams = (await client.query(
      'SELECT count(*)::int AS n FROM teams WHERE id = ANY($1::bigint[]) AND account_id = $2', [teamIds, acc]
    )).rows[0].n as number;
    if (okTeams !== teamIds.length) {
      throw Object.assign(new Error('В списке есть команда, которой уже нет, — обновите список'), { status: 400 });
    }

    await client.query('UPDATE dev_wiki_pages SET access_mode = $3 WHERE id = $1 AND account_id = $2', [pageId, acc, input.mode]);
    await client.query('DELETE FROM dev_wiki_access WHERE page_id = $1 AND account_id = $2', [pageId, acc]);
    for (const g of grants) {
      await client.query(
        `INSERT INTO dev_wiki_access (account_id, page_id, user_id, team_id, level, granted_by)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [acc, pageId, g.userId ?? null, g.teamId ?? null, g.level, viewer.userId]
      );
    }
  });
  return getWikiAccess(pageId, viewer);
}
