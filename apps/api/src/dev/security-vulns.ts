// Приём уязвимостей зависимостей (OSV-Scanner / нормализованные находки) в задачи «Разбора»
// и сводка открытых опасных уязвимостей для карточки релиза (GitLab #450).
import { t } from '@avateam/shared';
import { pool } from '../db.js';
import { accountId } from '../metamodel.js';
import { hasPermissionRole, runWithActorPermissions } from '../permission-context.js';
import { TASK_PROJECT_SQL } from '../project-progress.js';
import { NOT_DUPLICATE_SQL, RECORD_OPEN_SQL } from '../record-open.js';
import { saveRecordPage } from '../record-page/model.js';
import { createRecord, recordReadScopeSql, type Viewer } from '../records.js';
import { httpError } from './intake-common.js';
import { compositionOf, releaseHeads } from './product-releases.js';
import { projectsOfProduct } from './products.js';
import { assertProjectAccess, readScopeOf } from './project-access.js';
import { projectKeysOfRecords, taskKeyFormatter } from './project-key.js';
import { visibleProjectTitles } from './visible-projects.js';

export type VulnSeverityLevel = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
export type IngestAuthKind = 'session' | 'mcp' | 'ci_token';

export interface NormalizedVulnFinding {
  advisoryId: string;
  packageName: string;
  ecosystem: string;
  severity: VulnSeverityLevel;
  cvssScore: number | null;
  title: string;
  fixedVersion: string | null;
  installedVersion: string | null;
  url: string | null;
  projectId: number;
}

export interface RawVulnFindingInput {
  advisoryId: string;
  packageName: string;
  ecosystem?: string;
  severity?: string;
  cvssScore?: number | null;
  title?: string;
  summary?: string;
  fixedVersion?: string | null;
  installedVersion?: string | null;
  url?: string | null;
  projectId?: number;
}

export interface OsvVulnerability {
  id?: string;
  aliases?: string[];
  summary?: string;
  details?: string;
  severity?: Array<{ type?: string; score?: string }>;
  database_specific?: { severity?: string; cvss_score?: number };
  affected?: Array<{
    ranges?: Array<{ events?: Array<{ introduced?: string; fixed?: string }> }>;
  }>;
  references?: Array<{ type?: string; url?: string }>;
}

export interface OsvPackageEntry {
  package?: { name?: string; version?: string; ecosystem?: string };
  vulnerabilities?: OsvVulnerability[];
  groups?: Array<{ ids?: string[]; max_severity?: string }>;
}

export interface OsvScannerReport {
  projectId?: number;
  results: Array<{
    source?: { path?: string; type?: string };
    packages?: OsvPackageEntry[];
  }>;
}

export type VulnIngestPayload =
  | { projectId?: number; findings: RawVulnFindingInput[] }
  | OsvScannerReport;

export interface IngestedVulnTask {
  id: number;
  advisoryId: string;
  packageName: string;
  severity: 'P0' | 'P1';
  projectId: number;
  title: string;
}

export interface VulnIngestResult {
  created: number;
  deduplicated: number;
  skippedLowSeverity: number;
  tasks: IngestedVulnTask[];
}

export interface OpenVulnerabilityItem {
  id: number;
  key: string;
  title: string;
  advisoryId: string;
  packageName: string | null;
  ecosystem: string | null;
  severity: 'P0' | 'P1';
  fixedVersion: string | null;
  advisoryUrl: string | null;
  projectId: number | null;
  projectName: string | null;
  statusName: string | null;
  createdAt: string;
}

export interface SecurityVulnSummary {
  totalOpen: number;
  criticalCount: number;
  highCount: number;
  items: OpenVulnerabilityItem[];
}

const MAX_FINDINGS_PER_INGEST = 500;

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function roundUpCvss(val: number): number {
  const intInput = Math.round(val * 100000);
  if (intInput % 10000 === 0) return intInput / 100000;
  return (Math.floor(intInput / 10000) + 1) / 10;
}

/** Вычислить базовую оценку CVSS v3.0 / v3.1 из строки вектора (для вывода OSV-Scanner). */
export function parseCvssScore(raw: string | number | null | undefined): number | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw >= 0 && raw <= 10 ? raw : null;
  }
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const direct = Number(trimmed);
  if (Number.isFinite(direct) && direct >= 0 && direct <= 10) return direct;

  if (!/^CVSS:3\.[01]\//i.test(trimmed)) return null;
  const metrics = new Map<string, string>();
  for (const part of trimmed.split('/').slice(1)) {
    const [k, v] = part.split(':');
    if (k && v) metrics.set(k.toUpperCase(), v.toUpperCase());
  }
  const av = ({ N: 0.85, A: 0.62, L: 0.55, P: 0.2 } as Record<string, number>)[metrics.get('AV') ?? ''];
  const ac = ({ L: 0.77, H: 0.44 } as Record<string, number>)[metrics.get('AC') ?? ''];
  const scope = metrics.get('S');
  const prMap: Record<string, number> = scope === 'C'
    ? { N: 0.85, L: 0.68, H: 0.5 }
    : { N: 0.85, L: 0.62, H: 0.27 };
  const pr = prMap[metrics.get('PR') ?? ''];
  const ui = ({ N: 0.85, R: 0.62 } as Record<string, number>)[metrics.get('UI') ?? ''];
  const cia: Record<string, number> = { N: 0, L: 0.22, H: 0.56 };
  const c = cia[metrics.get('C') ?? ''];
  const i = cia[metrics.get('I') ?? ''];
  const a = cia[metrics.get('A') ?? ''];
  if (av === undefined || ac === undefined || pr === undefined || ui === undefined
    || c === undefined || i === undefined || a === undefined || (scope !== 'U' && scope !== 'C')) {
    return null;
  }
  const iss = 1 - (1 - c) * (1 - i) * (1 - a);
  const impact = scope === 'U'
    ? 6.42 * iss
    : 7.52 * (iss - 0.029) - 3.25 * Math.pow(iss - 0.02, 15);
  if (impact <= 0) return 0;
  const exploitability = 8.22 * av * ac * pr * ui;
  const base = scope === 'U'
    ? Math.min(impact + exploitability, 10)
    : Math.min(1.08 * (impact + exploitability), 10);
  return roundUpCvss(base);
}

export function normalizeVulnSeverity(raw?: string | null, cvssScore?: number | null): VulnSeverityLevel {
  const upper = (raw ?? '').trim().toUpperCase();
  if (upper === 'CRITICAL' || upper === 'P0') return 'CRITICAL';
  if (upper === 'HIGH' || upper === 'P1') return 'HIGH';
  if (upper === 'MEDIUM' || upper === 'MODERATE' || upper === 'P2') return 'MEDIUM';
  if (upper === 'LOW' || upper === 'P3') return 'LOW';
  if (cvssScore != null && Number.isFinite(cvssScore)) {
    if (cvssScore >= 9.0) return 'CRITICAL';
    if (cvssScore >= 7.0) return 'HIGH';
    if (cvssScore >= 4.0) return 'MEDIUM';
  }
  return 'LOW';
}

export function isDangerousVulnerability(severity: VulnSeverityLevel, cvssScore: number | null): boolean {
  return severity === 'CRITICAL' || severity === 'HIGH' || (cvssScore != null && cvssScore >= 7.0);
}

export function mapVulnTaskSeverity(severity: VulnSeverityLevel, cvssScore: number | null): 'P0' | 'P1' {
  if (severity === 'CRITICAL' || (cvssScore != null && cvssScore >= 9.0)) return 'P0';
  return 'P1';
}

function extractOsvFixedVersion(v: OsvVulnerability): string | null {
  for (const aff of v.affected ?? []) {
    for (const range of aff.ranges ?? []) {
      for (const ev of range.events ?? []) {
        if (ev.fixed && ev.fixed.trim()) return ev.fixed.trim();
      }
    }
  }
  return null;
}

export function safeHttpUrl(raw: string | null | undefined): string | null {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function extractOsvUrl(v: OsvVulnerability, advisoryId: string): string {
  const refs = v.references ?? [];
  const advisory = refs.find((r) => r.type === 'ADVISORY' && r.url)?.url
    ?? refs.find((r) => r.type === 'WEB' && r.url)?.url
    ?? refs.find((r) => r.url)?.url;
  const safe = safeHttpUrl(advisory);
  if (safe) return safe;
  return `https://osv.dev/vulnerability/${encodeURIComponent(advisoryId)}`;
}

/** Разобрать OSV-Scanner JSON или нормализованный массив находок в единый список. */
export function parseVulnerabilityPayload(
  payload: VulnIngestPayload,
  fallbackProjectId?: number,
): NormalizedVulnFinding[] {
  const defaultProjectId = payload.projectId ?? fallbackProjectId;
  const out: NormalizedVulnFinding[] = [];

  if ('findings' in payload && Array.isArray(payload.findings)) {
    for (const raw of payload.findings.slice(0, MAX_FINDINGS_PER_INGEST)) {
      const advisoryId = (raw.advisoryId ?? '').trim();
      const packageName = (raw.packageName ?? '').trim();
      const projectId = raw.projectId ?? defaultProjectId;
      if (!advisoryId || !packageName) {
        throw httpError(400, 'Каждая находка должна содержать advisoryId и packageName');
      }
      if (!projectId || !Number.isInteger(projectId) || projectId <= 0) {
        throw httpError(400, 'Укажите projectId для находок уязвимостей');
      }
      const cvssScore = parseCvssScore(raw.cvssScore ?? null);
      const severity = normalizeVulnSeverity(raw.severity, cvssScore);
      const title = (raw.title ?? raw.summary ?? '').trim() || `${advisoryId}: ${packageName}`;
      out.push({
        advisoryId,
        packageName,
        ecosystem: (raw.ecosystem ?? 'unknown').trim() || 'unknown',
        severity,
        cvssScore,
        title,
        fixedVersion: raw.fixedVersion?.trim() || null,
        installedVersion: raw.installedVersion?.trim() || null,
        url: safeHttpUrl(raw.url),
        projectId,
      });
    }
    return out;
  }

  if ('results' in payload && Array.isArray(payload.results)) {
    if (!defaultProjectId || !Number.isInteger(defaultProjectId) || defaultProjectId <= 0) {
      throw httpError(400, 'Для отчёта OSV-Scanner укажите projectId');
    }
    for (const res of payload.results) {
      for (const pkgEntry of res.packages ?? []) {
        const pkgName = (pkgEntry.package?.name ?? '').trim() || 'unknown-package';
        const ecosystem = (pkgEntry.package?.ecosystem ?? 'unknown').trim() || 'unknown';
        const installedVersion = pkgEntry.package?.version?.trim() || null;

        const groupScoreById = new Map<string, number>();
        for (const g of pkgEntry.groups ?? []) {
          const score = parseCvssScore(g.max_severity);
          if (score != null) {
            for (const id of g.ids ?? []) groupScoreById.set(id, score);
          }
        }

        for (const v of pkgEntry.vulnerabilities ?? []) {
          if (out.length >= MAX_FINDINGS_PER_INGEST) return out;
          const advisoryId = (v.id ?? v.aliases?.[0] ?? '').trim();
          if (!advisoryId) continue;

          let cvssScore: number | null = groupScoreById.get(advisoryId) ?? null;
          if (cvssScore == null && typeof v.database_specific?.cvss_score === 'number') {
            cvssScore = parseCvssScore(v.database_specific.cvss_score);
          }
          if (cvssScore == null) {
            for (const sev of v.severity ?? []) {
              const parsed = parseCvssScore(sev.score);
              if (parsed != null && (cvssScore == null || parsed > cvssScore)) {
                cvssScore = parsed;
              }
            }
          }

          const severity = normalizeVulnSeverity(v.database_specific?.severity, cvssScore);
          const title = (v.summary ?? '').trim() || `${advisoryId}: уязвимость в ${pkgName}`;
          out.push({
            advisoryId,
            packageName: pkgName,
            ecosystem,
            severity,
            cvssScore,
            title,
            fixedVersion: extractOsvFixedVersion(v),
            installedVersion,
            url: extractOsvUrl(v, advisoryId),
            projectId: defaultProjectId,
          });
        }
      }
    }
    return out;
  }

  throw httpError(400, 'Ожидается массив findings или отчёт OSV-Scanner (results)');
}

/** RBAC: загрузка уязвимостей доступна только owner/admin (сессия или MCP-ключ с правом create_record) или CI-токену. */
export function assertCanIngestVulnerabilities(
  viewer: Viewer,
  authKind: IngestAuthKind = 'session',
  allowedTools?: readonly string[],
): void {
  if (authKind === 'ci_token') return;
  if (viewer.isStaff === false) {
    throw httpError(403, 'Загрузка уязвимостей доступна только администраторам и CI');
  }
  const isAdmin = viewer.role === 'owner' || viewer.role === 'admin';
  if (!isAdmin) {
    throw httpError(403, 'Недостаточно прав: загрузка уязвимостей доступна только владельцу, администратору или CI-токену');
  }
  if (viewer.role !== 'owner' && hasPermissionRole()) {
    throw httpError(403, 'Дополнительная роль не разрешает автоматический приём уязвимостей');
  }
  if (authKind === 'mcp' && (!allowedTools || !allowedTools.includes('create_record'))) {
    throw httpError(403, t('MCP-ключ не разрешает создание записей'));
  }
}

function buildVulnerabilityPageHtml(f: NormalizedVulnFinding, taskSeverity: 'P0' | 'P1'): string {
  const lines = [
    `<strong>Уязвимость зависимости:</strong> ${escapeHtml(f.advisoryId)}`,
    `<strong>Пакет:</strong> ${escapeHtml(f.packageName)} (${escapeHtml(f.ecosystem)})${f.installedVersion ? ` · установлена ${escapeHtml(f.installedVersion)}` : ''}`,
    `<strong>Серьёзность:</strong> ${escapeHtml(f.severity)} (${taskSeverity})${f.cvssScore != null ? ` · CVSS ${f.cvssScore.toFixed(1)}` : ''}`,
    f.fixedVersion ? `<strong>Исправлено в версии:</strong> ${escapeHtml(f.fixedVersion)}` : '',
    f.url ? `<strong>Бюллетень:</strong> <a href="${escapeHtml(f.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(f.url)}</a>` : '',
    f.title ? `<strong>Описание:</strong> ${escapeHtml(f.title)}` : '',
  ].filter(Boolean);
  return lines.map((line) => `<p>${line}</p>`).join('');
}

/**
 * Принять находки уязвимостей: отфильтровать CRITICAL/HIGH (или CVSS >= 7.0),
 * дедуплицировать по data->>'advisoryId' + project_id среди неудалённых задач
 * и создать dev-задачи в «Разборе» (dev_intake_state = 'open') с P0/P1 и тегами ['security', 'dependency'].
 */
export async function ingestSecurityVulnerabilities(
  payload: VulnIngestPayload,
  viewer: Viewer,
  opts: { authKind?: IngestAuthKind; projectId?: number; allowedTools?: readonly string[] } = {},
): Promise<VulnIngestResult> {
  const authKind = opts.authKind ?? 'session';
  return runWithActorPermissions(viewer.userId, async () => {
    assertCanIngestVulnerabilities(viewer, authKind, opts.allowedTools);
    const acc = await accountId();
    const parsed = parseVulnerabilityPayload(payload, opts.projectId);

    const dangerous: NormalizedVulnFinding[] = [];
    let skippedLowSeverity = 0;
    for (const f of parsed) {
      if (isDangerousVulnerability(f.severity, f.cvssScore)) {
        dangerous.push(f);
      } else {
        skippedLowSeverity += 1;
      }
    }

    if (!dangerous.length) {
      return { created: 0, deduplicated: 0, skippedLowSeverity, tasks: [] };
    }

    // Дедупликация внутри текущего пакета по projectId + advisoryId (без учёта регистра).
    const seenInBatch = new Set<string>();
    const uniqueDangerous: NormalizedVulnFinding[] = [];
    let deduplicated = 0;
    for (const f of dangerous) {
      const key = `${f.projectId}:${f.advisoryId.toLowerCase()}`;
      if (seenInBatch.has(key)) {
        deduplicated += 1;
        continue;
      }
      seenInBatch.add(key);
      uniqueDangerous.push(f);
    }

    // Проверяем существование и доступность всех затронутых проектов, а также уже созданные задачи.
    const byProject = new Map<number, NormalizedVulnFinding[]>();
    for (const f of uniqueDangerous) {
      const list = byProject.get(f.projectId) ?? [];
      list.push(f);
      byProject.set(f.projectId, list);
    }

    const existingKeys = new Set<string>();
    for (const [projectId, items] of byProject.entries()) {
      await assertProjectAccess(projectId, viewer);
      const advisoryLower = items.map((i) => i.advisoryId.toLowerCase());
      const { rows } = await pool.query<{ advisoryId: string }>(
        `SELECT LOWER(r.data->>'advisoryId') AS "advisoryId"
           FROM records r
           JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
          WHERE r.account_id = $1
            AND r.project_id = $2
            AND r.deleted_at IS NULL
            AND LOWER(COALESCE(r.data->>'advisoryId', '')) = ANY($3::text[])`,
        [acc, projectId, advisoryLower],
      );
      for (const row of rows) {
        if (row.advisoryId) existingKeys.add(`${projectId}:${row.advisoryId}`);
      }
    }

    const tasks: IngestedVulnTask[] = [];
    for (const f of uniqueDangerous) {
      const key = `${f.projectId}:${f.advisoryId.toLowerCase()}`;
      if (existingKeys.has(key)) {
        deduplicated += 1;
        continue;
      }
      const taskSeverity = mapVulnTaskSeverity(f.severity, f.cvssScore);
      const title = `[${taskSeverity}] ${f.packageName}: ${f.advisoryId} — ${f.title}`.slice(0, 300);
      const created = await createRecord(
        {
          objectTypeKey: 'task',
          title,
          projectId: f.projectId,
          assigneeIds: [],
          data: {
            _dev: true,
            severity: taskSeverity,
            priority: 1,
            tags: ['security', 'dependency'],
            advisoryId: f.advisoryId,
            packageName: f.packageName,
            ecosystem: f.ecosystem,
            vulnSeverity: f.severity,
            ...(f.cvssScore != null ? { cvssScore: f.cvssScore } : {}),
            ...(f.fixedVersion ? { fixedVersion: f.fixedVersion } : {}),
            ...(f.installedVersion ? { installedVersion: f.installedVersion } : {}),
            ...(f.url ? { advisoryUrl: f.url } : {}),
          },
        },
        viewer.userId,
      );
      const taskId = Number(created.id);

      // Помещаем задачу в «Разбор» проекта (dev_intake_state = 'open').
      await pool.query(
        `INSERT INTO dev_intake_state (record_id, account_id, state)
         VALUES ($1, $2, 'open')
         ON CONFLICT (record_id) DO UPDATE SET state = 'open', updated_at = now()`,
        [taskId, acc],
      );
      await saveRecordPage(taskId, buildVulnerabilityPageHtml(f, taskSeverity), viewer.userId);

      existingKeys.add(key);
      tasks.push({
        id: taskId,
        advisoryId: f.advisoryId,
        packageName: f.packageName,
        severity: taskSeverity,
        projectId: f.projectId,
        title,
      });
    }

    return {
      created: tasks.length,
      deduplicated,
      skippedLowSeverity,
      tasks,
    };
  });
}

/** Сводка открытых критических/высоких уязвимостей по проекту или релизу (для индикатора в карточке релиза). */
export async function getSecurityVulnerabilitiesSummary(
  viewer: Viewer,
  opts: { projectId?: number; releaseId?: number } = {},
): Promise<SecurityVulnSummary> {
  if (viewer.isStaff === false) {
    throw httpError(403, 'Сводка уязвимостей доступна только сотрудникам');
  }
  return runWithActorPermissions(viewer.userId, async () => {
    const acc = await accountId();
    const projectIds = new Set<number>();
    const releaseRecordIds = new Set<number>();

    if (opts.releaseId != null) {
      const head = (await releaseHeads(viewer, { releaseIds: [opts.releaseId] }))[0];
      if (!head) throw httpError(404, 'Релиз не найден');
      const [prodProjects, comp] = await Promise.all([
        projectsOfProduct(head.productId),
        compositionOf([head], acc),
      ]);
      projectIds.add(head.productId);
      for (const pid of prodProjects) projectIds.add(pid);
      for (const pair of comp) releaseRecordIds.add(pair.recordId);
    }

    if (opts.projectId != null) {
      await assertProjectAccess(opts.projectId, viewer);
      projectIds.add(opts.projectId);
      for (const pid of await projectsOfProduct(opts.projectId)) projectIds.add(pid);
    }

    const params: unknown[] = [acc];
    const where: string[] = [
      'r.account_id = $1',
      'r.deleted_at IS NULL',
      RECORD_OPEN_SQL,
      NOT_DUPLICATE_SQL,
      "NULLIF(btrim(COALESCE(r.data->>'advisoryId', '')), '') IS NOT NULL",
      "(UPPER(COALESCE(r.data->>'severity', '')) IN ('P0', 'P1', 'CRITICAL', 'HIGH') OR UPPER(COALESCE(r.data->>'vulnSeverity', '')) IN ('CRITICAL', 'HIGH'))",
    ];

    if (projectIds.size || releaseRecordIds.size) {
      const scopeBranches: string[] = [];
      if (projectIds.size) {
        params.push([...projectIds]);
        scopeBranches.push(`${TASK_PROJECT_SQL} = ANY($${params.length}::bigint[])`);
      }
      if (releaseRecordIds.size) {
        params.push([...releaseRecordIds]);
        scopeBranches.push(`r.id = ANY($${params.length}::bigint[])`);
      }
      where.push(`(${scopeBranches.join(' OR ')})`);
    }

    const scope = recordReadScopeSql(viewer, params, await readScopeOf(viewer));
    const { rows } = await pool.query<{
      id: string;
      title: string;
      advisoryId: string;
      packageName: string | null;
      ecosystem: string | null;
      severity: string | null;
      vulnSeverity: string | null;
      fixedVersion: string | null;
      advisoryUrl: string | null;
      projectId: string | null;
      statusName: string | null;
      createdAt: Date | string;
    }>(
      `SELECT r.id,
              r.title,
              r.data->>'advisoryId' AS "advisoryId",
              NULLIF(btrim(COALESCE(r.data->>'packageName', '')), '') AS "packageName",
              NULLIF(btrim(COALESCE(r.data->>'ecosystem', '')), '') AS ecosystem,
              NULLIF(btrim(COALESCE(r.data->>'severity', '')), '') AS severity,
              NULLIF(btrim(COALESCE(r.data->>'vulnSeverity', '')), '') AS "vulnSeverity",
              NULLIF(btrim(COALESCE(r.data->>'fixedVersion', '')), '') AS "fixedVersion",
              NULLIF(btrim(COALESCE(r.data->>'advisoryUrl', '')), '') AS "advisoryUrl",
              ${TASK_PROJECT_SQL} AS "projectId",
              s.name AS "statusName",
              r.created_at AS "createdAt"
         FROM records r
         JOIN object_types ot ON ot.id = r.object_type_id AND ot.key = 'task'
         LEFT JOIN statuses s ON s.id = r.status_id
        WHERE ${where.join(' AND ')} ${scope}
        ORDER BY CASE WHEN UPPER(COALESCE(r.data->>'severity', r.data->>'vulnSeverity', '')) IN ('P0', 'CRITICAL') THEN 0 ELSE 1 END,
                 r.created_at DESC, r.id DESC
        LIMIT 100`,
      params,
    );

    const ids = rows.map((r) => Number(r.id));
    const [keys, titles] = await Promise.all([
      ids.length ? projectKeysOfRecords(ids, acc) : Promise.resolve(new Map<number, string>()),
      rows.length ? visibleProjectTitles(viewer, rows.map((r) => (r.projectId ? Number(r.projectId) : null))) : Promise.resolve(new Map<number, string>()),
    ]);
    const keyOf = taskKeyFormatter(keys);

    let criticalCount = 0;
    let highCount = 0;
    const items: OpenVulnerabilityItem[] = rows.map((r) => {
      const id = Number(r.id);
      const sevUpper = (r.severity ?? r.vulnSeverity ?? '').toUpperCase();
      const sev: 'P0' | 'P1' = sevUpper === 'P0' || sevUpper === 'CRITICAL' ? 'P0' : 'P1';
      if (sev === 'P0') criticalCount += 1;
      else highCount += 1;
      const pid = r.projectId != null && titles.has(Number(r.projectId)) ? Number(r.projectId) : null;
      return {
        id,
        key: keyOf(id),
        title: r.title,
        advisoryId: r.advisoryId,
        packageName: r.packageName,
        ecosystem: r.ecosystem,
        severity: sev,
        fixedVersion: r.fixedVersion,
        advisoryUrl: r.advisoryUrl,
        projectId: pid,
        projectName: pid != null ? titles.get(pid) ?? null : null,
        statusName: r.statusName,
        createdAt: r.createdAt instanceof Date ? r.createdAt.toISOString() : new Date(r.createdAt).toISOString(),
      };
    });

    return {
      totalOpen: items.length,
      criticalCount,
      highCount,
      items,
    };
  });
}
