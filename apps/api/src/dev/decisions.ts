// Журнал архитектурных и продуктовых решений проекта (ADR) (GitLab #433):
// нумерация внутри проекта, статусы (действует / заменено / отменено), цепочка замен,
// связь с задачами/релизом/вики и импорт из существующей страницы вики без потери текста.
import { pool, tx, type Db } from '../db.js';
import { accountId } from '../metamodel.js';
import { runWithActorPermissions } from '../permission-context.js';
import { can } from '../permissions.js';
import { NOT_DUPLICATE_SQL, RECORD_OPEN_SQL } from '../record-open.js';
import { assertMayChangeTask, recordReadScopeSql, type Viewer } from '../records.js';
import { displayNameSql } from '../user-name.js';
import { httpError } from './intake-common.js';
import { releaseHeads } from './product-releases.js';
import { assertProjectAccess, readScopeForRecords } from './project-access.js';
import { projectKeysOfRecords, taskKeyFormatter } from './project-key.js';
import { visibleProjectTitles } from './visible-projects.js';
import { getPage } from './wiki.js';
import { wikiVisibleSql } from './wiki-access.js';
import { t } from '@avateam/shared';

export const DEV_DECISION_STATUSES = ['active', 'superseded', 'revoked'] as const;
export type DevDecisionStatus = (typeof DEV_DECISION_STATUSES)[number];

export const MAX_DECISION_TITLE_LEN = 300;
export const MAX_DECISION_TEXT_LEN = 10000;
export const MAX_DECISION_RECORDS_BATCH = 100;

export interface DevDecisionLinkedRecord {
  id: number;
  key: string;
  title: string;
  statusName: string | null;
  closed: boolean;
}

export interface DevDecisionRef {
  id: number;
  number: number;
  title: string;
}

export interface DevDecisionItem {
  id: number;
  projectId: number;
  projectName: string;
  number: number;
  title: string;
  decision: string;
  rationale: string;
  status: DevDecisionStatus;
  supersededById: number | null;
  supersededBy: DevDecisionRef | null;
  decidedBy: number | null;
  decidedByName: string | null;
  decidedAt: string;
  releaseId: number | null;
  release: { id: number; name: string; version: string | null } | null;
  wikiPageId: number | null;
  wikiPage: { id: number; title: string } | null;
  records: DevDecisionLinkedRecord[];
  createdAt: string;
  updatedAt: string;
}

export interface DevDecisionsCounts {
  all: number;
  active: number;
  superseded: number;
  revoked: number;
}

export interface DevDecisionsListResult {
  items: DevDecisionItem[];
  counts: DevDecisionsCounts;
  canManage: boolean;
}

export interface CreateDevDecisionInput {
  projectId: number;
  title: string;
  decision?: string;
  rationale?: string;
  decidedAt?: string;
  releaseId?: number | null;
  wikiPageId?: number | null;
  recordIds?: number[];
}

export interface UpdateDevDecisionInput {
  title?: string;
  decision?: string;
  rationale?: string;
  status?: DevDecisionStatus;
  supersededById?: number | null;
  decidedAt?: string;
  releaseId?: number | null;
  wikiPageId?: number | null;
  recordIds?: number[];
}

export interface SupersedeDecisionInput {
  status: 'superseded' | 'revoked';
  supersededById?: number | null;
  newDecision?: {
    title: string;
    decision?: string;
    rationale?: string;
  };
}

export interface ParsedWikiDecision {
  title: string;
  decision: string;
  rationale: string;
}

interface RawDecisionRow {
  id: string;
  projectId: string;
  number: number;
  title: string;
  decision: string;
  rationale: string;
  status: DevDecisionStatus;
  supersededById: string | null;
  decidedBy: string | null;
  decidedByName: string | null;
  decidedAt: Date | string;
  releaseId: string | null;
  wikiPageId: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

function assertStaff(viewer: Viewer): void {
  if (viewer.isStaff === false) throw httpError(403, 'Журнал решений доступен только сотрудникам');
}

function toIso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, code) => {
      const n = Number(code);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    });
}

function htmlToPlainLines(html: string): string {
  const withBreaks = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote|pre)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ');
  const stripped = withBreaks.replace(/<[^>]+>/g, '');
  return decodeHtmlEntities(stripped)
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter((line, idx, arr) => line.length > 0 || (idx > 0 && arr[idx - 1]!.length > 0))
    .join('\n')
    .trim();
}

function splitDecisionAndRationale(body: string): { decision: string; rationale: string } {
  const lines = body.split('\n');
  const decisionLines: string[] = [];
  const rationaleLines: string[] = [];
  let bucket: 'decision' | 'rationale' = 'decision';
  let sawExplicitRationale = false;

  for (const line of lines) {
    const decisionMatch = /^(?:решение|итог|выбор|decision)\s*[:—-]\s*(.*)$/i.exec(line);
    if (decisionMatch) {
      bucket = 'decision';
      if (decisionMatch[1]!.trim()) decisionLines.push(decisionMatch[1]!.trim());
      continue;
    }
    const rationaleMatch = /^(?:обоснование|причина|контекст|почему|аргументация|rationale|context)\s*[:—-]\s*(.*)$/i.exec(line);
    if (rationaleMatch) {
      bucket = 'rationale';
      sawExplicitRationale = true;
      if (rationaleMatch[1]!.trim()) rationaleLines.push(rationaleMatch[1]!.trim());
      continue;
    }
    if (bucket === 'rationale') rationaleLines.push(line);
    else decisionLines.push(line);
  }

  if (!sawExplicitRationale) {
    return {
      decision: body.slice(0, MAX_DECISION_TEXT_LEN),
      rationale: '',
    };
  }
  const decision = decisionLines.join('\n').trim();
  const rationale = rationaleLines.join('\n').trim();
  if (!decision && rationale) {
    return { decision: rationale.slice(0, MAX_DECISION_TEXT_LEN), rationale: '' };
  }
  return {
    decision: decision.slice(0, MAX_DECISION_TEXT_LEN),
    rationale: rationale.slice(0, MAX_DECISION_TEXT_LEN),
  };
}

/**
 * Разобрать страницу вики на записи журнала решений (ADR) без потери содержимого:
 * каждый заголовок H1–H3 становится отдельной записью, текст до первого заголовка
 * также сохраняется. Если заголовков нет — вся страница переносится целиком.
 */
export function parseWikiDecisions(
  pageTitle: string,
  blocks: ReadonlyArray<{ type: string; html?: string }>,
): ParsedWikiDecision[] {
  const fallbackTitle = pageTitle.trim().slice(0, MAX_DECISION_TITLE_LEN) || 'Решение из вики';
  const combinedHtml = blocks
    .filter((b) => b.type === 'text' && typeof b.html === 'string' && b.html.trim().length > 0)
    .map((b) => b.html!)
    .join('\n');

  if (!combinedHtml.trim()) {
    return [{ title: fallbackTitle, decision: '', rationale: '' }];
  }

  const headingRe = /<h([1-3])\b[^>]*>([\s\S]*?)<\/h\1>/gi;
  const matches: Array<{ start: number; end: number; heading: string }> = [];
  for (let m = headingRe.exec(combinedHtml); m !== null; m = headingRe.exec(combinedHtml)) {
    const heading = htmlToPlainLines(m[2] ?? '').replace(/\s+/g, ' ').trim();
    if (heading) {
      matches.push({ start: m.index, end: m.index + m[0].length, heading });
    }
  }

  if (!matches.length) {
    const fullText = htmlToPlainLines(combinedHtml);
    const { decision, rationale } = splitDecisionAndRationale(fullText);
    return [{ title: fallbackTitle, decision, rationale }];
  }

  const results: ParsedWikiDecision[] = [];
  const introText = htmlToPlainLines(combinedHtml.slice(0, matches[0]!.start));
  if (introText) {
    const { decision, rationale } = splitDecisionAndRationale(introText);
    results.push({ title: fallbackTitle, decision, rationale });
  }

  for (let i = 0; i < matches.length; i += 1) {
    const cur = matches[i]!;
    const nextStart = i + 1 < matches.length ? matches[i + 1]!.start : combinedHtml.length;
    const sectionText = htmlToPlainLines(combinedHtml.slice(cur.end, nextStart));
    const { decision, rationale } = splitDecisionAndRationale(sectionText);
    results.push({
      title: cur.heading.slice(0, MAX_DECISION_TITLE_LEN),
      decision,
      rationale,
    });
  }

  return results;
}

const SELECT_DECISION_SQL = `
  SELECT d.id,
         d.project_id AS "projectId",
         d.number,
         d.title,
         d.decision,
         d.rationale,
         d.status,
         d.superseded_by_id AS "supersededById",
         d.decided_by AS "decidedBy",
         ${displayNameSql('u')} AS "decidedByName",
         d.decided_at AS "decidedAt",
         d.release_id AS "releaseId",
         d.wiki_page_id AS "wikiPageId",
         d.created_at AS "createdAt",
         d.updated_at AS "updatedAt"
    FROM dev_decisions d
    LEFT JOIN users u ON u.id = d.decided_by AND u.account_id = d.account_id
`;

async function readRawDecision(acc: number, id: number, db: Db = pool): Promise<RawDecisionRow | null> {
  const { rows } = await db.query<RawDecisionRow>(
    `${SELECT_DECISION_SQL} WHERE d.account_id = $1 AND d.id = $2`,
    [acc, id],
  );
  return rows[0] ?? null;
}

async function assertRecordsVisible(acc: number, viewer: Viewer, recordIds: readonly number[], db: Db = pool): Promise<number[]> {
  const unique = [...new Set(recordIds)];
  if (!unique.length) return [];
  if (unique.length > MAX_DECISION_RECORDS_BATCH) {
    throw httpError(400, t('За раз можно привязать не более {v0} задач', { v0: MAX_DECISION_RECORDS_BATCH }));
  }
  const params: unknown[] = [acc, unique];
  const scope = recordReadScopeSql(viewer, params, await readScopeForRecords(viewer, unique));
  const { rows } = await db.query<{ id: string }>(
    `SELECT r.id
       FROM records r
      WHERE r.account_id = $1 AND r.id = ANY($2::bigint[]) AND r.deleted_at IS NULL ${scope}`,
    params,
  );
  if (rows.length !== unique.length) {
    throw httpError(404, 'Одна или несколько задач не найдены или недоступны');
  }
  return unique;
}

async function assertWikiReadableIfSet(_acc: number, viewer: Viewer, wikiPageId: number | null | undefined): Promise<void> {
  if (wikiPageId == null) return;
  const page = await getPage(wikiPageId, viewer, 'wiki');
  if (!page) throw httpError(404, 'Страница вики не найдена или недоступна');
}

async function assertReleaseVisibleIfSet(viewer: Viewer, releaseId: number | null | undefined): Promise<void> {
  if (releaseId == null) return;
  const head = (await releaseHeads(viewer, { releaseIds: [releaseId] }))[0];
  if (!head) throw httpError(404, 'Релиз не найден');
}

async function assertSupersedeTarget(
  acc: number,
  projectId: number,
  decisionId: number,
  supersededById: number,
  db: Db = pool,
): Promise<void> {
  if (supersededById === decisionId) {
    throw httpError(400, 'Решение не может заменять само себя');
  }
  const { rows } = await db.query<{ id: string; project_id: string }>(
    `SELECT id, project_id FROM dev_decisions WHERE account_id = $1 AND id = $2`,
    [acc, supersededById],
  );
  if (!rows.length || Number(rows[0]!.project_id) !== projectId) {
    throw httpError(400, 'Заменяющее решение должно относиться к тому же проекту');
  }
}

async function nextDecisionNumber(client: Db, acc: number, projectId: number): Promise<number> {
  await client.query('SELECT pg_advisory_xact_lock($1::int, $2::int)', [acc % 2147483647, projectId % 2147483647]);
  const { rows } = await client.query<{ nextNum: number }>(
    `SELECT (COALESCE(MAX(number), 0) + 1)::int AS "nextNum"
       FROM dev_decisions
      WHERE account_id = $1 AND project_id = $2`,
    [acc, projectId],
  );
  return Number(rows[0]?.nextNum ?? 1);
}

async function enrichDecisions(acc: number, viewer: Viewer, rows: readonly RawDecisionRow[]): Promise<DevDecisionItem[]> {
  if (!rows.length) return [];

  const ids = rows.map((r) => Number(r.id));
  const projectIds = [...new Set(rows.map((r) => Number(r.projectId)))];
  const supersededIds = [...new Set(rows.flatMap((r) => (r.supersededById ? [Number(r.supersededById)] : [])))];
  const releaseIds = [...new Set(rows.flatMap((r) => (r.releaseId ? [Number(r.releaseId)] : [])))];
  const wikiIds = [...new Set(rows.flatMap((r) => (r.wikiPageId ? [Number(r.wikiPageId)] : [])))];

  const [projectTitles, supersededRes, releases, wikiRes, linkRes] = await Promise.all([
    visibleProjectTitles(viewer, projectIds),
    supersededIds.length
      ? pool.query<{ id: string; number: number; title: string }>(
          `SELECT id, number, title FROM dev_decisions WHERE account_id = $1 AND id = ANY($2::bigint[])`,
          [acc, supersededIds],
        )
      : Promise.resolve({ rows: [] as Array<{ id: string; number: number; title: string }> }),
    releaseIds.length ? releaseHeads(viewer, { releaseIds }) : Promise.resolve([]),
    wikiIds.length
      ? pool.query<{ id: string; title: string }>(
          `SELECT p.id, p.title
             FROM dev_wiki_pages p
            WHERE p.account_id = $1
              AND p.id = ANY($2::bigint[])
              AND p.space = 'wiki'
              AND ${wikiVisibleSql('p.id', '$1', viewer)}`,
          [acc, wikiIds],
        )
      : Promise.resolve({ rows: [] as Array<{ id: string; title: string }> }),
    pool.query<{ decisionId: string; recordId: string }>(
      `SELECT decision_id AS "decisionId", record_id AS "recordId"
         FROM dev_decision_records
        WHERE account_id = $1 AND decision_id = ANY($2::bigint[])
        ORDER BY record_id ASC`,
      [acc, ids],
    ),
  ]);

  const supersededMap = new Map<number, DevDecisionRef>(
    supersededRes.rows.map((s) => [Number(s.id), { id: Number(s.id), number: Number(s.number), title: s.title }]),
  );
  const releaseMap = new Map(releases.map((h) => [h.id, { id: h.id, name: h.name, version: h.version }]));
  const wikiMap = new Map(wikiRes.rows.map((w) => [Number(w.id), { id: Number(w.id), title: w.title }]));

  const allRecordIds = [...new Set(linkRes.rows.map((l) => Number(l.recordId)))];
  const recordById = new Map<number, DevDecisionLinkedRecord>();
  if (allRecordIds.length) {
    const params: unknown[] = [acc, allRecordIds];
    const scope = recordReadScopeSql(viewer, params, await readScopeForRecords(viewer, allRecordIds));
    const [recRes, keys] = await Promise.all([
      pool.query<{ id: string; title: string; statusName: string | null; closed: boolean }>(
        `SELECT r.id, r.title, s.name AS "statusName", NOT ${RECORD_OPEN_SQL} AS closed
           FROM records r
           LEFT JOIN statuses s ON s.id = r.status_id
          WHERE r.account_id = $1 AND r.id = ANY($2::bigint[]) AND r.deleted_at IS NULL AND ${NOT_DUPLICATE_SQL} ${scope}`,
        params,
      ),
      projectKeysOfRecords(allRecordIds, acc),
    ]);
    const keyOf = taskKeyFormatter(keys);
    for (const r of recRes.rows) {
      const rid = Number(r.id);
      recordById.set(rid, {
        id: rid,
        key: keyOf(rid),
        title: r.title,
        statusName: r.statusName ?? null,
        closed: r.closed,
      });
    }
  }

  const recordsByDecision = new Map<number, DevDecisionLinkedRecord[]>();
  for (const l of linkRes.rows) {
    const rec = recordById.get(Number(l.recordId));
    if (!rec) continue;
    const did = Number(l.decisionId);
    const list = recordsByDecision.get(did) ?? [];
    list.push(rec);
    recordsByDecision.set(did, list);
  }

  return rows.map((r) => {
    const id = Number(r.id);
    const pid = Number(r.projectId);
    const supId = r.supersededById != null ? Number(r.supersededById) : null;
    const relId = r.releaseId != null ? Number(r.releaseId) : null;
    const wId = r.wikiPageId != null ? Number(r.wikiPageId) : null;
    const rel = relId != null ? releaseMap.get(relId) ?? null : null;
    const wikiPage = wId != null ? wikiMap.get(wId) ?? null : null;
    return {
      id,
      projectId: pid,
      projectName: projectTitles.get(pid) ?? `#${pid}`,
      number: Number(r.number),
      title: r.title,
      decision: r.decision,
      rationale: r.rationale,
      status: r.status,
      supersededById: supId != null && supersededMap.has(supId) ? supId : null,
      supersededBy: supId != null ? supersededMap.get(supId) ?? null : null,
      decidedBy: r.decidedBy != null ? Number(r.decidedBy) : null,
      decidedByName: r.decidedByName ?? null,
      decidedAt: toIso(r.decidedAt),
      releaseId: rel ? rel.id : null,
      release: rel,
      wikiPageId: wikiPage ? wikiPage.id : null,
      wikiPage,
      records: recordsByDecision.get(id) ?? [],
      createdAt: toIso(r.createdAt),
      updatedAt: toIso(r.updatedAt),
    };
  });
}

async function computeCanManage(viewer: Viewer, projectId?: number): Promise<boolean> {
  const [canCreate, canEdit] = await Promise.all([
    can('task', viewer.role, 'create'),
    can('task', viewer.role, 'edit'),
  ]);
  if (!canCreate || !canEdit) return false;
  if (projectId == null) return true;
  return assertMayChangeTask(projectId, viewer.userId).then(() => true, () => false);
}

/** Список решений по проекту, статусу и/или привязанной задаче. */
export async function listDevDecisions(
  viewer: Viewer,
  opts: { projectId?: number; status?: DevDecisionStatus; recordId?: number } = {},
): Promise<DevDecisionsListResult> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    if (opts.projectId != null) {
      await assertProjectAccess(opts.projectId, viewer);
    }
    if (opts.recordId != null) {
      await assertRecordsVisible(acc, viewer, [opts.recordId]);
    }
    if (opts.projectId == null && opts.recordId == null) {
      throw httpError(400, 'Укажите projectId или recordId');
    }

    const baseWhere: string[] = ['d.account_id = $1'];
    const baseParams: unknown[] = [acc];

    if (opts.projectId != null) {
      baseParams.push(opts.projectId);
      baseWhere.push(`d.project_id = $${baseParams.length}`);
    }
    if (opts.recordId != null) {
      baseParams.push(opts.recordId);
      baseWhere.push(`EXISTS (
        SELECT 1 FROM dev_decision_records dr
         WHERE dr.account_id = d.account_id AND dr.decision_id = d.id AND dr.record_id = $${baseParams.length}
      )`);
    }

    const listParams = [...baseParams];
    const listWhere = [...baseWhere];
    if (opts.status) {
      listParams.push(opts.status);
      listWhere.push(`d.status = $${listParams.length}`);
    }

    const [rowsRes, countRes, canManage] = await Promise.all([
      pool.query<RawDecisionRow>(
        `${SELECT_DECISION_SQL}
          WHERE ${listWhere.join(' AND ')}
          ORDER BY d.number DESC, d.id DESC
          LIMIT 300`,
        listParams,
      ),
      pool.query<{ status: DevDecisionStatus; cnt: number }>(
        `SELECT d.status, COUNT(*)::int AS cnt
           FROM dev_decisions d
          WHERE ${baseWhere.join(' AND ')}
          GROUP BY d.status`,
        baseParams,
      ),
      computeCanManage(viewer, opts.projectId),
    ]);

    let visibleRows = rowsRes.rows;
    if (opts.projectId == null && visibleRows.length) {
      const titles = await visibleProjectTitles(viewer, visibleRows.map((r) => Number(r.projectId)));
      visibleRows = visibleRows.filter((r) => titles.has(Number(r.projectId)));
    }

    const counts: DevDecisionsCounts = { all: 0, active: 0, superseded: 0, revoked: 0 };
    for (const c of countRes.rows) {
      const n = Number(c.cnt);
      counts.all += n;
      if (c.status === 'active') counts.active = n;
      else if (c.status === 'superseded') counts.superseded = n;
      else if (c.status === 'revoked') counts.revoked = n;
    }

    const items = await enrichDecisions(acc, viewer, visibleRows);
    return { items, counts, canManage };
  });
}

/** Прочитать одно решение (ADR) по id. */
export async function getDevDecision(id: number, viewer: Viewer): Promise<DevDecisionItem> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    const row = await readRawDecision(acc, id);
    if (!row) throw httpError(404, 'Решение не найдено');
    await assertProjectAccess(Number(row.projectId), viewer);
    return (await enrichDecisions(acc, viewer, [row]))[0]!;
  });
}

/** Создать решение с автоинкрементом номера внутри проекта. */
export async function createDevDecision(input: CreateDevDecisionInput, viewer: Viewer): Promise<DevDecisionItem> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    if (!(await can('task', viewer.role, 'create'))) {
      throw httpError(403, 'Недостаточно прав для создания решения');
    }
    const acc = await accountId();
    await assertProjectAccess(input.projectId, viewer);
    await assertMayChangeTask(input.projectId, viewer.userId);

    const title = input.title.trim();
    if (!title) throw httpError(400, 'Укажите заголовок решения');
    await assertReleaseVisibleIfSet(viewer, input.releaseId);
    await assertWikiReadableIfSet(acc, viewer, input.wikiPageId);
    const recordIds = input.recordIds?.length ? await assertRecordsVisible(acc, viewer, input.recordIds) : [];
    const decidedAt = input.decidedAt ? toIso(input.decidedAt) : new Date().toISOString();

    const createdId = await tx(async (c) => {
      const num = await nextDecisionNumber(c, acc, input.projectId);
      const { rows } = await c.query<{ id: string }>(
        `INSERT INTO dev_decisions (
           account_id, project_id, number, title, decision, rationale, status,
           decided_by, decided_at, release_id, wiki_page_id
         ) VALUES ($1, $2, $3, $4, $5, $6, 'active', $7, $8, $9, $10)
         RETURNING id`,
        [
          acc,
          input.projectId,
          num,
          title.slice(0, MAX_DECISION_TITLE_LEN),
          (input.decision ?? '').trim().slice(0, MAX_DECISION_TEXT_LEN),
          (input.rationale ?? '').trim().slice(0, MAX_DECISION_TEXT_LEN),
          viewer.userId,
          decidedAt,
          input.releaseId ?? null,
          input.wikiPageId ?? null,
        ],
      );
      const id = Number(rows[0]!.id);
      if (recordIds.length) {
        await c.query(
          `INSERT INTO dev_decision_records (account_id, decision_id, record_id)
           SELECT $1, $2, x FROM unnest($3::bigint[]) x
           ON CONFLICT (decision_id, record_id) DO NOTHING`,
          [acc, id, recordIds],
        );
      }
      return id;
    });

    const row = await readRawDecision(acc, createdId);
    if (!row) throw httpError(500, 'Решение не найдено после сохранения');
    return (await enrichDecisions(acc, viewer, [row]))[0]!;
  });
}

/** Обновить решение (текст, обоснование, статус, замену, связи с релизом/вики/задачами). */
export async function updateDevDecision(id: number, input: UpdateDevDecisionInput, viewer: Viewer): Promise<DevDecisionItem> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    if (!(await can('task', viewer.role, 'edit'))) {
      throw httpError(403, 'Недостаточно прав для редактирования решения');
    }
    const acc = await accountId();
    const existing = await readRawDecision(acc, id);
    if (!existing) throw httpError(404, 'Решение не найдено');
    const projectId = Number(existing.projectId);
    await assertProjectAccess(projectId, viewer);
    await assertMayChangeTask(projectId, viewer.userId);

    const nextTitle = input.title !== undefined ? input.title.trim() : existing.title;
    if (!nextTitle) throw httpError(400, 'Заголовок решения не может быть пустым');
    const nextDecision = input.decision !== undefined ? input.decision.trim().slice(0, MAX_DECISION_TEXT_LEN) : existing.decision;
    const nextRationale = input.rationale !== undefined ? input.rationale.trim().slice(0, MAX_DECISION_TEXT_LEN) : existing.rationale;
    const nextStatus = input.status ?? existing.status;
    let nextSupersededById = input.supersededById !== undefined
      ? input.supersededById
      : (existing.supersededById != null ? Number(existing.supersededById) : null);
    if (nextStatus === 'active' || nextStatus === 'revoked') {
      nextSupersededById = null;
    }
    if (nextSupersededById != null) {
      await assertSupersedeTarget(acc, projectId, id, nextSupersededById);
    }

    const nextDecidedAt = input.decidedAt !== undefined ? toIso(input.decidedAt) : toIso(existing.decidedAt);
    const nextReleaseId = input.releaseId !== undefined
      ? input.releaseId
      : (existing.releaseId != null ? Number(existing.releaseId) : null);
    const nextWikiPageId = input.wikiPageId !== undefined
      ? input.wikiPageId
      : (existing.wikiPageId != null ? Number(existing.wikiPageId) : null);

    if (input.releaseId !== undefined) await assertReleaseVisibleIfSet(viewer, input.releaseId);
    if (input.wikiPageId !== undefined) await assertWikiReadableIfSet(acc, viewer, input.wikiPageId);
    const nextRecordIds = input.recordIds !== undefined
      ? await assertRecordsVisible(acc, viewer, input.recordIds)
      : undefined;

    await tx(async (c) => {
      await c.query(
        `UPDATE dev_decisions
            SET title = $3,
                decision = $4,
                rationale = $5,
                status = $6,
                superseded_by_id = $7,
                decided_at = $8,
                release_id = $9,
                wiki_page_id = $10,
                updated_at = now()
          WHERE account_id = $1 AND id = $2`,
        [
          acc,
          id,
          nextTitle.slice(0, MAX_DECISION_TITLE_LEN),
          nextDecision,
          nextRationale,
          nextStatus,
          nextSupersededById,
          nextDecidedAt,
          nextReleaseId,
          nextWikiPageId,
        ],
      );
      if (nextRecordIds !== undefined) {
        await c.query('DELETE FROM dev_decision_records WHERE account_id = $1 AND decision_id = $2', [acc, id]);
        if (nextRecordIds.length) {
          await c.query(
            `INSERT INTO dev_decision_records (account_id, decision_id, record_id)
             SELECT $1, $2, x FROM unnest($3::bigint[]) x
             ON CONFLICT (decision_id, record_id) DO NOTHING`,
            [acc, id, nextRecordIds],
          );
        }
      }
    });

    const updated = await readRawDecision(acc, id);
    if (!updated) throw httpError(404, 'Решение не найдено');
    return (await enrichDecisions(acc, viewer, [updated]))[0]!;
  });
}

/** Заменить решение (указать заменяющее или создать новое атомарно) либо отменить его. */
export async function supersedeDevDecision(
  id: number,
  input: SupersedeDecisionInput,
  viewer: Viewer,
): Promise<{ decision: DevDecisionItem; replacement: DevDecisionItem | null }> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    if (!(await can('task', viewer.role, 'edit'))) {
      throw httpError(403, 'Недостаточно прав для изменения статуса решения');
    }
    const acc = await accountId();
    const existing = await readRawDecision(acc, id);
    if (!existing) throw httpError(404, 'Решение не найдено');
    const projectId = Number(existing.projectId);
    await assertProjectAccess(projectId, viewer);
    await assertMayChangeTask(projectId, viewer.userId);

    let replacementId: number | null = null;
    if (input.status === 'superseded') {
      if (input.newDecision) {
        if (!(await can('task', viewer.role, 'create'))) {
          throw httpError(403, 'Недостаточно прав для создания заменяющего решения');
        }
        const repTitle = input.newDecision.title.trim();
        if (!repTitle) throw httpError(400, 'Укажите заголовок нового решения');
      } else if (input.supersededById != null) {
        await assertSupersedeTarget(acc, projectId, id, input.supersededById);
      }
    }

    await tx(async (c) => {
      if (input.status === 'superseded' && input.newDecision) {
        const num = await nextDecisionNumber(c, acc, projectId);
        const { rows } = await c.query<{ id: string }>(
          `INSERT INTO dev_decisions (
             account_id, project_id, number, title, decision, rationale, status, decided_by, decided_at
           ) VALUES ($1, $2, $3, $4, $5, $6, 'active', $7, now())
           RETURNING id`,
          [
            acc,
            projectId,
            num,
            input.newDecision.title.trim().slice(0, MAX_DECISION_TITLE_LEN),
            (input.newDecision.decision ?? '').trim().slice(0, MAX_DECISION_TEXT_LEN),
            (input.newDecision.rationale ?? '').trim().slice(0, MAX_DECISION_TEXT_LEN),
            viewer.userId,
          ],
        );
        replacementId = Number(rows[0]!.id);
      } else if (input.status === 'superseded' && input.supersededById != null) {
        replacementId = input.supersededById;
      }

      await c.query(
        `UPDATE dev_decisions
            SET status = $3,
                superseded_by_id = $4,
                updated_at = now()
          WHERE account_id = $1 AND id = $2`,
        [acc, id, input.status, input.status === 'superseded' ? replacementId : null],
      );
    });

    const [updatedRow, repRow] = await Promise.all([
      readRawDecision(acc, id),
      replacementId != null ? readRawDecision(acc, replacementId) : Promise.resolve(null),
    ]);
    if (!updatedRow) throw httpError(404, 'Решение не найдено');
    const enriched = await enrichDecisions(acc, viewer, repRow ? [updatedRow, repRow] : [updatedRow]);
    return {
      decision: enriched[0]!,
      replacement: repRow ? enriched[1] ?? null : null,
    };
  });
}

/** Привязать задачи к решению. */
export async function linkDecisionRecords(
  decisionId: number,
  recordIds: readonly number[],
  viewer: Viewer,
): Promise<DevDecisionItem> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    if (!(await can('task', viewer.role, 'edit'))) {
      throw httpError(403, 'Недостаточно прав для привязки задач к решению');
    }
    const acc = await accountId();
    const existing = await readRawDecision(acc, decisionId);
    if (!existing) throw httpError(404, 'Решение не найдено');
    const projectId = Number(existing.projectId);
    await assertProjectAccess(projectId, viewer);
    await assertMayChangeTask(projectId, viewer.userId);

    const validIds = await assertRecordsVisible(acc, viewer, recordIds);
    if (validIds.length) {
      await tx(async (c) => {
        await c.query(
          `INSERT INTO dev_decision_records (account_id, decision_id, record_id)
           SELECT $1, $2, x FROM unnest($3::bigint[]) x
           ON CONFLICT (decision_id, record_id) DO NOTHING`,
          [acc, decisionId, validIds],
        );
        await c.query('UPDATE dev_decisions SET updated_at = now() WHERE account_id = $1 AND id = $2', [acc, decisionId]);
      });
    }
    const updated = await readRawDecision(acc, decisionId);
    if (!updated) throw httpError(404, 'Решение не найдено');
    return (await enrichDecisions(acc, viewer, [updated]))[0]!;
  });
}

/** Отвязать задачу от решения. */
export async function unlinkDecisionRecord(
  decisionId: number,
  recordId: number,
  viewer: Viewer,
): Promise<DevDecisionItem> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    if (!(await can('task', viewer.role, 'edit'))) {
      throw httpError(403, 'Недостаточно прав для отвязки задачи от решения');
    }
    const acc = await accountId();
    const existing = await readRawDecision(acc, decisionId);
    if (!existing) throw httpError(404, 'Решение не найдено');
    const projectId = Number(existing.projectId);
    await assertProjectAccess(projectId, viewer);
    await assertMayChangeTask(projectId, viewer.userId);

    await pool.query(
      'DELETE FROM dev_decision_records WHERE account_id = $1 AND decision_id = $2 AND record_id = $3',
      [acc, decisionId, recordId],
    );
    await pool.query('UPDATE dev_decisions SET updated_at = now() WHERE account_id = $1 AND id = $2', [acc, decisionId]);

    const updated = await readRawDecision(acc, decisionId);
    if (!updated) throw httpError(404, 'Решение не найдено');
    return (await enrichDecisions(acc, viewer, [updated]))[0]!;
  });
}

/** Импортировать решения из существующей страницы вики, разбирая заголовки без потери содержимого. */
export async function importDecisionsFromWiki(
  projectId: number,
  wikiPageId: number,
  viewer: Viewer,
): Promise<{ imported: DevDecisionItem[]; count: number }> {
  assertStaff(viewer);
  return runWithActorPermissions(viewer.userId, async () => {
    if (!(await can('task', viewer.role, 'create'))) {
      throw httpError(403, 'Недостаточно прав для импорта решений');
    }
    const acc = await accountId();
    await assertProjectAccess(projectId, viewer);
    await assertMayChangeTask(projectId, viewer.userId);

    const page = await getPage(wikiPageId, viewer, 'wiki');
    if (!page) throw httpError(404, 'Страница вики не найдена или недоступна');

    const parsed = parseWikiDecisions(page.title, page.blocks);
    const createdIds = await tx(async (c) => {
      const startNum = await nextDecisionNumber(c, acc, projectId);
      const ids: number[] = [];
      for (let i = 0; i < parsed.length; i += 1) {
        const entry = parsed[i]!;
        const { rows } = await c.query<{ id: string }>(
          `INSERT INTO dev_decisions (
             account_id, project_id, number, title, decision, rationale, status,
             decided_by, decided_at, wiki_page_id
           ) VALUES ($1, $2, $3, $4, $5, $6, 'active', $7, now(), $8)
           RETURNING id`,
          [
            acc,
            projectId,
            startNum + i,
            entry.title.slice(0, MAX_DECISION_TITLE_LEN),
            entry.decision.slice(0, MAX_DECISION_TEXT_LEN),
            entry.rationale.slice(0, MAX_DECISION_TEXT_LEN),
            viewer.userId,
            wikiPageId,
          ],
        );
        ids.push(Number(rows[0]!.id));
      }
      return ids;
    });

    const { rows } = await pool.query<RawDecisionRow>(
      `${SELECT_DECISION_SQL} WHERE d.account_id = $1 AND d.id = ANY($2::bigint[]) ORDER BY d.number ASC`,
      [acc, createdIds],
    );
    const imported = await enrichDecisions(acc, viewer, rows);
    return { imported, count: imported.length };
  });
}
