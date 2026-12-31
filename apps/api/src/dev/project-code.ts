// Продукт и код проекта (GitLab #358, миграция 0323).
//
// Раздел «Разработка» ведёт работу над продуктами целиком, а код — только один
// из видов такой работы. У проекта три состояния по коду: код в нашем GitLab,
// код во внешнем репозитории, кода нет. Незаполненное — «не указано»: старые
// проекты не меняются, пока человек сам не скажет, что это за проект.
//
// Репозитории по фактическим связям задач (project-links.ts) этим не
// заменяются: здесь то, что человек объявил явно.
import { pool, runWithAccount, tx } from '../db.js';
import { accountId } from '../metamodel.js';
import { normalizeBaseUrl } from '../git/urls.js';
import { normalizeProjectKey, projectKeyProblem } from './project-key.js';
import { openReleaseCount, productGaps, visibleProductsOf, type ProductRef } from './products.js';
import { canAccessProject } from './project-access.js';
import { projectLogoUrl } from './project-logo.js';
import type { Viewer } from '../records.js';
import { visibleCounterpartyTitles, visibleProjectsAmong } from './visible-projects.js';
import { t } from '@avateam/shared';

export const PROJECT_CODE_MODES = ['gitlab', 'external', 'none'] as const;
export type ProjectCodeMode = (typeof PROJECT_CODE_MODES)[number];

export interface ProjectCodeRepo {
  id: number;
  name: string;
  url: string;
}

/** Тип проекта: внутренний — делаем для себя, внешний — для заказчика. */
export const PROJECT_KINDS = ['internal', 'external'] as const;
export type ProjectKind = (typeof PROJECT_KINDS)[number];

export function normalizeProjectKind(value: unknown): ProjectKind | null {
  return typeof value === 'string' && (PROJECT_KINDS as readonly string[]).includes(value) ? value as ProjectKind : null;
}

export interface ProjectCode {
  /** Тип проекта; null — не указано. */
  kind: ProjectKind | null;
  /** Прежний признак «Продукт»: теперь то же, что `kind === 'internal'`. Оставлен для старых клиентов. */
  isProduct: boolean;
  /** Ключ задач проекта («KZ» → KZ-60408); null — общий AVA. */
  taskKey: string | null;
  /** В какой проект входит; null — верхний уровень или родитель смотрящему не виден. */
  parentId: number | null;
  /** Отметка «сам продукт»: проект верхнего уровня, который выпускает релизы (GitLab #386). */
  isProductRoot: boolean;
  /** Чего не хватает отмеченному продукту; работу это не останавливает, но новый релиз не завести. */
  productGaps: string[];
  /** Продукт, в который входит проект; null — его нет, проект сам продукт или продукт не виден. */
  product: ProductRef | null;
  /** Короткое описание проекта для шапки карточки. */
  summary: string;
  /** Адрес логотипа проекта; null — логотипа нет. */
  logoUrl: string | null;
  /** Заказчик внешнего проекта, текстом (устаревший ввод, если контрагент не выбран из справочника). */
  customer: string;
  /** Заказчик как связь с записью контрагента (records.counterparty_id); null — не задан или скрыт от смотрящего (GitLab #372). */
  customerRecord: { id: number; title: string } | null;
  /** null — не указано. */
  codeMode: ProjectCodeMode | null;
  externalUrl: string;
  /** Репозитории аккаунта, явно отнесённые к проекту. */
  repos: ProjectCodeRepo[];
}

export interface ProjectCodeInput {
  kind: ProjectKind | null;
  isProduct: boolean;
  /** Нет поля — ключ не трогать (старый клиент); null — снять. */
  taskKey?: string | null;
  /** Нет поля — родителя не трогать; null — поднять на верхний уровень. */
  parentId?: number | null;
  /** Нет поля — отметку «сам продукт» не трогать. */
  isProductRoot?: boolean;
  /** Нет поля — описание не трогать. */
  summary?: string;
  /** Нет поля — заказчика текстом не трогать. */
  customer?: string;
  /** Нет поля — связь с контрагентом не трогать; null — снять. */
  customerId?: number | null;
  codeMode: ProjectCodeMode | null;
  externalUrl: string;
  repoIds: number[];
}

export const EMPTY_PROJECT_CODE: ProjectCode = { kind: null, isProduct: false, taskKey: null, parentId: null, isProductRoot: false, productGaps: [], product: null, summary: '', customer: '', customerRecord: null, logoUrl: null,
  codeMode: null, externalUrl: '', repos: [],
};

const PRODUCT_WITH_PARENT = 'Продукт не входит в другой проект: выберите верхний уровень или снимите отметку «Сам продукт»';

function badRequest(message: string): Error {
  return Object.assign(new Error(message), { status: 400 });
}

/**
 * Внешняя ссылка: только http(s), без логина и пароля в адресе — она
 * показывается всем, кто видит проект. Пустая строка — ссылки нет.
 */
export function normalizeExternalRepoUrl(raw: unknown): string {
  if (raw == null) return '';
  if (typeof raw !== 'string') throw badRequest('Ссылка на репозиторий должна быть строкой');
  const text = raw.trim();
  if (!text) return '';
  if (text.length > 500 || /\s/.test(text)) throw badRequest('Неверная ссылка на репозиторий');
  let parsed: URL;
  try { parsed = new URL(text); } catch { throw badRequest('Неверная ссылка на репозиторий'); }
  if (!/^https?:$/.test(parsed.protocol) || !parsed.hostname) throw badRequest('Ссылка на репозиторий должна начинаться с http:// или https://');
  if (parsed.username || parsed.password) throw badRequest('В ссылке на репозиторий не должно быть логина и пароля');
  return parsed.href.replace(/\/$/, '');
}

/**
 * Приводит `parentId` (число или положительную числовую строку) к целому ID или `null` (#734).
 * Отклоняет булевы значения, массивы, объекты и нецелые/неположительные числа.
 */
export function normalizeProjectParentId(raw: unknown): number | null {
  if (raw === null) return null;
  if (typeof raw === 'number') {
    if (Number.isSafeInteger(raw) && raw > 0) return raw;
    throw badRequest('Неверный родительский проект');
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (/^[1-9]\d{0,14}$/.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
    }
  }
  throw badRequest('Неверный родительский проект');
}

/**
 * Приводит настройку к непротиворечивому виду. То, что к выбранному режиму не
 * относится, не стирается молча в базе чужими руками — оно просто не
 * принимается: «кода нет» с репозиториями или внешняя ссылка при коде в GitLab
 * были бы двумя правдами об одном проекте.
 */
export function normalizeProjectCodeInput(raw: unknown): ProjectCodeInput {
  if (!raw || typeof raw !== 'object') throw badRequest('Неверные настройки кода проекта');
  const o = raw as Record<string, unknown>;
  const mode = o.codeMode ?? null;
  if (mode !== null && !PROJECT_CODE_MODES.includes(mode as ProjectCodeMode)) {
    throw badRequest('Неизвестное значение «Где код»');
  }
  const codeMode = mode as ProjectCodeMode | null;
  const ids = Array.isArray(o.repoIds) ? o.repoIds : [];
  if (ids.length > 50 || ids.some((x) => !Number.isSafeInteger(x) || (x as number) <= 0)) {
    throw badRequest('Неверный список репозиториев');
  }
  const repoIds = [...new Set(ids as number[])];
  const externalUrl = normalizeExternalRepoUrl(o.externalUrl);
  if (codeMode === 'none' && (repoIds.length || externalUrl)) {
    throw badRequest('У проекта без кода не может быть репозиториев');
  }
  if (codeMode === 'external' && !externalUrl) {
    throw badRequest('Укажите ссылку на внешний репозиторий');
  }
  // Новый клиент присылает kind. Старый — только isProduct: галочка означала «внутренний».
  if ('kind' in o && o.kind != null && normalizeProjectKind(o.kind) === null) {
    throw badRequest(t('Тип проекта должен быть одним из: {v0}', { v0: PROJECT_KINDS.join(', ') }));
  }
  const kind = 'kind' in o ? normalizeProjectKind(o.kind) : (o.isProduct === true ? 'internal' : null);
  const parentGiven = 'parentId' in o && o.parentId !== undefined;
  const parentId = parentGiven ? normalizeProjectParentId(o.parentId) : null;
  if (o.isProductRoot !== undefined && typeof o.isProductRoot !== 'boolean') throw badRequest('Неверная отметка «Сам продукт»');
  if (o.isProductRoot === true && parentId !== null) throw badRequest(PRODUCT_WITH_PARENT);
  const summary = textField(o.summary, 1000, 'Описание проекта');
  const customer = textField(o.customer, 200, 'Заказчик');
  const customerIdGiven = 'customerId' in o && o.customerId !== undefined;
  const rawCustomerId = o.customerId;
  if (customerIdGiven && rawCustomerId !== null && (typeof rawCustomerId !== 'number' || !Number.isSafeInteger(rawCustomerId) || rawCustomerId <= 0)) {
    throw badRequest('Неверный заказчик');
  }
  const customerId: number | null = customerIdGiven && typeof rawCustomerId === 'number' ? rawCustomerId : null;
  const keyGiven = 'taskKey' in o && o.taskKey !== undefined;
  const taskKey = keyGiven ? normalizeProjectKey(o.taskKey) : undefined;
  if (taskKey) {
    const problem = projectKeyProblem(taskKey);
    if (problem) throw badRequest(problem);
  }
  return {
    kind,
    isProduct: kind === 'internal',
    ...(keyGiven ? { taskKey: taskKey ?? null } : {}),
    ...(parentGiven ? { parentId } : {}),
    ...(typeof o.isProductRoot === 'boolean' ? { isProductRoot: o.isProductRoot } : {}),
    ...(summary !== undefined ? { summary } : {}),
    ...(customer !== undefined ? { customer } : {}),
    ...(customerIdGiven ? { customerId } : {}),
    codeMode,
    externalUrl: codeMode === 'gitlab' ? '' : externalUrl,
    repoIds: codeMode === 'external' ? [] : repoIds,
  };
}

/** Необязательное текстовое поле: нет в запросе — undefined, иначе строка без краевых пробелов. */
function textField(value: unknown, max: number, label: string): string | undefined {
  if (value === undefined) return undefined;
  if (value !== null && typeof value !== 'string') throw badRequest(t('{v0}: нужен текст', { v0: label }));
  const text = (value ?? '').trim();
  if (text.length > max) throw badRequest(t('{v0}: не длиннее {v1} знаков', { v0: label, v1: max }));
  return text;
}

interface RepoRow { id: string | number; title: string; base_url: string; project_path: string }

function toRepo(r: RepoRow): ProjectCodeRepo {
  return {
    id: Number(r.id),
    name: r.title || r.project_path,
    url: `${normalizeBaseUrl(r.base_url) ?? r.base_url}/${r.project_path.split('/').map(encodeURIComponent).join('/')}`,
  };
}

/** Репозитории аккаунта для выбора в карточке проекта — без секретов и настроек вебхука. */
export async function projectRepoOptions(): Promise<ProjectCodeRepo[]> {
  const acc = await accountId();
  const { rows } = await pool.query<RepoRow>(
    `SELECT id, title, base_url, project_path FROM git_repos
      WHERE account_id = $1 ORDER BY is_primary DESC, lower(base_url), lower(project_path)`, [acc]);
  return rows.map(toRepo);
}

/**
 * Настройка кода проекта; строки нет — «не продукт, не указано».
 * Закрытый от смотрящего родитель не выдаётся ни номером, ни признаком.
 */
export async function getProjectCode(projectId: number, viewer: Viewer): Promise<ProjectCode> {
  const acc = await accountId();
  const [head, repos] = await Promise.all([
    pool.query<{
      project_kind: string | null; task_key: string | null; parent_project_id: string | number | null;
      code_mode: ProjectCodeMode | null; external_url: string | null; summary: string | null; customer_name: string | null;
      logo_hash: string | null; is_product_root: boolean | null; counterparty_id: string | number | null;
    }>(
      `SELECT pc.is_product_root, pc.project_kind, pc.task_key, pc.parent_project_id, pc.code_mode,
              pc.external_url, pc.summary, pc.customer_name, pc.logo_hash, r.counterparty_id
         FROM records r
         LEFT JOIN project_code pc ON pc.project_id = r.id AND pc.account_id = r.account_id
        WHERE r.id = $1 AND r.account_id = $2`,
      [projectId, acc]),
    pool.query<RepoRow>(
      `SELECT g.id, g.title, g.base_url, g.project_path
         FROM project_repos pr JOIN git_repos g ON g.id = pr.repo_id AND g.account_id = $2
        WHERE pr.project_id = $1 AND pr.account_id = $2
        ORDER BY g.is_primary DESC, lower(g.base_url), lower(g.project_path)`,
      [projectId, acc]),
  ]);
  const row = head.rows[0];
  const kind = normalizeProjectKind(row?.project_kind);
  const parentId = row?.parent_project_id == null ? null : Number(row.parent_project_id);
  const counterpartyId = row?.counterparty_id == null ? null : Number(row.counterparty_id);
  const isProductRoot = row?.is_product_root === true;
  const [parents, products, gaps, counterparties] = await Promise.all([
    visibleProjectsAmong(viewer, [parentId]),
    parentId === null ? null : visibleProductsOf(viewer, [projectId]),
    isProductRoot ? productGaps(projectId) : [],
    visibleCounterpartyTitles(viewer, [counterpartyId]),
  ]);
  const customerTitle = counterpartyId !== null ? counterparties.get(counterpartyId) : undefined;
  return {
    kind,
    isProduct: kind === 'internal',
    taskKey: row?.task_key ?? null,
    parentId: parentId !== null && parents.has(parentId) ? parentId : null,
    isProductRoot,
    productGaps: gaps,
    product: products?.get(projectId) ?? null,
    summary: row?.summary ?? '',
    customer: row?.customer_name ?? '',
    customerRecord: counterpartyId !== null && customerTitle !== undefined ? { id: counterpartyId, title: customerTitle } : null,
    logoUrl: projectLogoUrl(projectId, row?.logo_hash),
    codeMode: row?.code_mode ?? null,
    externalUrl: row?.external_url ?? '',
    repos: repos.rows.map(toRepo),
  };
}

/** Признаки для списка проектов: одним запросом на все проекты аккаунта. Родителя перед показом проверяют на видимость. */
export async function projectCodeFlags(): Promise<Map<number, {
  kind: ProjectKind | null; isProduct: boolean; codeMode: ProjectCodeMode | null; taskKey: string | null;
  parentId: number | null; isProductRoot: boolean; logoUrl: string | null;
}>> {
  const acc = await accountId();
  const { rows } = await pool.query<{ project_id: string | number; project_kind: string | null; code_mode: ProjectCodeMode | null; task_key: string | null;
    parent_project_id: string | number | null; is_product_root: boolean; logo_hash: string | null }>(
    `SELECT project_id, is_product_root, project_kind, code_mode, task_key, parent_project_id, logo_hash FROM project_code WHERE account_id = $1`, [acc]);
  return new Map(rows.map((r) => {
    const id = Number(r.project_id);
    const kind = normalizeProjectKind(r.project_kind);
    return [id, { kind, isProduct: kind === 'internal', codeMode: r.code_mode ?? null, taskKey: r.task_key ?? null,
      parentId: r.parent_project_id == null ? null : Number(r.parent_project_id), isProductRoot: r.is_product_root === true,
      logoUrl: projectLogoUrl(id, r.logo_hash),
    }];
  }));
}

/**
 * Сохраняет настройку. Запись проекта и право менять её проверяет маршрут;
 * здесь — что это действительно проект аккаунта и что репозитории свои.
 */
export async function saveProjectCode(projectId: number, raw: unknown, viewer: Viewer): Promise<ProjectCode> {
  const input = normalizeProjectCodeInput(raw);
  const rawObj = raw as Record<string, unknown>;
  // Частичное сохранение (#756): отсутствующие поля не перезаписывают соседние блоки настроек.
  const setKind = ('kind' in rawObj && rawObj.kind !== undefined) || ('isProduct' in rawObj && rawObj.isProduct !== undefined);
  const setCodeMode = 'codeMode' in rawObj && rawObj.codeMode !== undefined;
  const setExternalUrl = 'externalUrl' in rawObj && rawObj.externalUrl !== undefined;
  const setRepos = 'repoIds' in rawObj && rawObj.repoIds !== undefined;
  const updateExternalUrl = setExternalUrl || (setCodeMode && (input.codeMode === 'none' || input.codeMode === 'gitlab'));
  const updateRepos = setRepos || (setCodeMode && (input.codeMode === 'none' || input.codeMode === 'external'));
  const acc = await accountId();
  // Закрытого родителя или контрагента форма не знает: снять или подменить связь,
  // которой человек не видел, он не мог решить (и в record_actions не должен утечь её id).
  const [hiddenParent, currentCustomer] = await Promise.all([
    input.parentId !== undefined || input.isProductRoot === true ? hasHiddenParent(projectId, acc, viewer) : Promise.resolve(false),
    input.customerId !== undefined ? currentCounterpartyState(projectId, acc, viewer) : Promise.resolve(null),
  ]);
  if (hiddenParent && input.parentId !== undefined && input.parentId !== null) {
    throw badRequest(t('Изменить родительский проект у вас не получится — обратитесь к администратору'));
  }
  const keepParent = hiddenParent && input.parentId === null;
  if (currentCustomer?.hidden && input.customerId !== null) {
    throw badRequest('Изменить заказчика этого проекта у вас не получится — обратитесь к администратору');
  }
  const keepCustomerRecord = currentCustomer?.hidden === true && input.customerId === null;
  const setCustomerRecord = input.customerId !== undefined && !keepCustomerRecord;
  const newCustomerId = input.customerId ?? null;
  if (setCustomerRecord && newCustomerId !== null) {
    if (newCustomerId === projectId) throw badRequest('Неверный заказчик');
    const visibleCp = await visibleCounterpartyTitles(viewer, [newCustomerId]);
    if (!visibleCp.has(newCustomerId)) throw badRequest('Контрагент не найден');
  }
  await tx(async (client) => {
    const project = await client.query<{ counterparty_id: string | number | null }>(
      `SELECT r.counterparty_id FROM records r JOIN object_types ot ON ot.id = r.object_type_id
        WHERE r.id = $1 AND r.account_id = $2 AND ot.key = 'project' AND r.deleted_at IS NULL
        FOR UPDATE OF r`, [projectId, acc]);
    if (!project.rowCount) throw Object.assign(new Error('Проект не найден'), { status: 404 });
    const oldCounterpartyId = project.rows[0]?.counterparty_id == null ? null : Number(project.rows[0].counterparty_id);
    if (currentCustomer !== null && oldCounterpartyId !== currentCustomer.rawId) {
      throw Object.assign(new Error('Заказчик проекта изменился — обновите страницу и повторите'), { status: 409 });
    }
    if (setCustomerRecord && newCustomerId !== null) {
      const cp = await client.query(
        `SELECT 1 FROM records r JOIN object_types ot ON ot.id = r.object_type_id
          WHERE r.id = $1 AND r.account_id = $2 AND ot.key IN ('counterparty', 'contact') AND r.deleted_at IS NULL`,
        [newCustomerId, acc]);
      if (!cp.rowCount) throw badRequest('Контрагент не найден');
    }
    const setParent = input.parentId !== undefined && !keepParent;
    const newParent = input.parentId ?? null;
    const was = (await client.query<{ root: boolean; parent: string | null; codeMode: ProjectCodeMode | null }>(
      `SELECT is_product_root AS root, parent_project_id AS parent, code_mode AS "codeMode"
         FROM project_code WHERE project_id = $1 AND account_id = $2`,
      [projectId, acc])).rows[0];
    const effectiveCodeMode = setCodeMode ? input.codeMode : (was?.codeMode ?? null);
    if (!setCodeMode) {
      if (effectiveCodeMode === 'none' && ((updateRepos && input.repoIds.length > 0) || (updateExternalUrl && input.externalUrl !== ''))) {
        throw badRequest('У проекта без кода не может быть репозиториев');
      }
      if (effectiveCodeMode === 'external' && updateExternalUrl && !input.externalUrl) {
        throw badRequest('Укажите ссылку на внешний репозиторий');
      }
    }
    const finalExternalUrl = effectiveCodeMode === 'gitlab' || effectiveCodeMode === 'none' ? '' : input.externalUrl;
    const finalRepoIds = effectiveCodeMode === 'external' || effectiveCodeMode === 'none' ? [] : input.repoIds;
    if (updateRepos && finalRepoIds.length) {
      const known = await client.query<{ id: string | number }>(
        `SELECT id FROM git_repos WHERE account_id = $1 AND id = ANY($2::bigint[])`, [acc, finalRepoIds]);
      if (known.rowCount !== finalRepoIds.length) throw badRequest('Репозиторий не найден');
    }
    const wasRoot = was?.root === true;
    const isRoot = input.isProductRoot ?? wasRoot;
    if (isRoot && newParent !== null) throw badRequest(PRODUCT_WITH_PARENT);
    if (isRoot && !wasRoot && !setParent && was?.parent != null) {
      // Закрытый родитель: о нём человек не знает, и отказ его не называет.
      throw badRequest(keepParent || hiddenParent ? 'Отметить этот проект продуктом у вас не получится — обратитесь к администратору' : PRODUCT_WITH_PARENT);
    }
    if (wasRoot && !isRoot) {
      const open = await openReleaseCount(projectId, client);
      if (open) throw Object.assign(new Error(t('У продукта есть незакрытые релизы ({v0}) — сначала закройте их', { v0: open })), { status: 409 });
    }
    if (newParent !== null) {
      if (newParent === projectId) throw badRequest('Проект не может входить сам в себя');
      const parent = await client.query(
        `SELECT 1 FROM records r JOIN object_types ot ON ot.id = r.object_type_id
          WHERE r.id = $1 AND r.account_id = $2 AND ot.key = 'project' AND r.deleted_at IS NULL`, [newParent, acc]);
      if (!parent.rowCount || !(await canAccessProject(newParent, viewer, client))) {
        throw badRequest('Родительский проект не найден');
      }
      // Поднимаемся от будущего родителя вверх: встретили сам проект — получился бы круг.
      const loop = await client.query(
        `WITH RECURSIVE up AS (
           SELECT $1::bigint AS id, 1 AS depth
           UNION ALL
           SELECT pc.parent_project_id, up.depth + 1
             FROM up JOIN project_code pc ON pc.project_id = up.id AND pc.account_id = $2
            WHERE pc.parent_project_id IS NOT NULL AND up.depth < 50
         )
         SELECT 1 FROM up WHERE id = $3 LIMIT 1`, [newParent, acc, projectId]);
      if (loop.rowCount) throw badRequest('Нельзя вложить проект в собственный вложенный проект');
    }
    const setKey = input.taskKey !== undefined;
    const newKey = input.taskKey ?? null;
    if (newKey) {
      // Ключ выдаётся одному проекту навсегда: прежние ключи продолжают читаться
      // в старых коммитах, поэтому второму проекту тот же ключ не отдаём.
      const owner = await client.query<{ project_id: string | number; title: string | null }>(
        `SELECT k.project_id, r.title FROM project_task_keys k LEFT JOIN records r ON r.id = k.project_id
          WHERE k.account_id = $1 AND k.key = $2 FOR UPDATE OF k`, [acc, newKey]);
      const taken = owner.rows[0];
      if (taken && Number(taken.project_id) !== projectId) {
        const takenProjectId = Number(taken.project_id);
        if (!(await runWithAccount(acc, () => canAccessProject(takenProjectId, viewer, client)))) {
          throw badRequest(t('Ключ {v0} уже используется другим проектом', { v0: newKey }));
        }
        throw badRequest(t('Ключ {v0} уже выдан проекту «{v1}»', { v0: newKey, v1: taken.title ?? taken.project_id }));
      }
      if (!taken) {
        await client.query(
          `INSERT INTO project_task_keys (account_id, key, project_id) VALUES ($1, $2, $3)`, [acc, newKey, projectId]);
      }
    }
    await client.query(
      `INSERT INTO project_code (project_id, account_id, is_product, code_mode, external_url, updated_by, updated_at, project_kind, task_key,
                                 parent_project_id, summary, customer_name, is_product_root)
       VALUES ($1, $2, $3, $4, $5, $6, now(), $7, $9, $11, COALESCE($12, ''), COALESCE($13, ''), $14)
       ON CONFLICT (project_id) DO UPDATE
         SET is_product = CASE WHEN $15::boolean THEN EXCLUDED.is_product ELSE project_code.is_product END,
             project_kind = CASE WHEN $15::boolean THEN EXCLUDED.project_kind ELSE project_code.project_kind END,
             code_mode = CASE WHEN $16::boolean THEN EXCLUDED.code_mode ELSE project_code.code_mode END,
             task_key = CASE WHEN $8::boolean THEN EXCLUDED.task_key ELSE project_code.task_key END,
             parent_project_id = CASE WHEN $10::boolean THEN EXCLUDED.parent_project_id ELSE project_code.parent_project_id END,
             summary = COALESCE($12, project_code.summary),
             customer_name = COALESCE($13, project_code.customer_name), is_product_root = EXCLUDED.is_product_root,
             external_url = CASE WHEN $17::boolean THEN EXCLUDED.external_url ELSE project_code.external_url END,
             updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [projectId, acc, input.isProduct, input.codeMode, finalExternalUrl, viewer.userId, input.kind, setKey, newKey, setParent, newParent,
       input.summary ?? null, input.customer ?? null, isRoot, setKind, setCodeMode, updateExternalUrl]);
    if (setCustomerRecord && newCustomerId !== oldCounterpartyId) {
      await client.query(
        `UPDATE records SET counterparty_id = $3, updated_at = now() WHERE id = $1 AND account_id = $2`,
        [projectId, acc, newCustomerId]);
      await client.query(
        `INSERT INTO record_actions (record_id, author_id, type, payload) VALUES ($1, $2, 'field_change', $3)`,
        [projectId, viewer.userId, JSON.stringify({
          changes: [{ key: 'counterpartyId', label: 'Контрагент', old: oldCounterpartyId, new: newCustomerId }],
        })]);
    }
    if (updateRepos) {
      await client.query(
        `DELETE FROM project_repos WHERE project_id = $1 AND account_id = $2 AND NOT (repo_id = ANY($3::bigint[]))`,
        [projectId, acc, finalRepoIds]);
      if (finalRepoIds.length) {
        await client.query(
          `INSERT INTO project_repos (project_id, repo_id, account_id)
           SELECT $1, x, $2 FROM unnest($3::bigint[]) AS x ON CONFLICT DO NOTHING`,
          [projectId, acc, finalRepoIds]);
      }
    }
    // После записи: «код ведётся» и репозитории могли прийти этой же формой.
    if (isRoot && !wasRoot) {
      const gaps = await productGaps(projectId, client);
      if (gaps.length) throw Object.assign(new Error(t('Чтобы отметить проект продуктом, не хватает: {v0}', { v0: gaps.join(', ') })), { status: 409 });
    }
  });
  return getProjectCode(projectId, viewer);
}

/** Проект вложен туда, куда смотрящему доступа нет. */
async function hasHiddenParent(projectId: number, acc: number, viewer: Viewer): Promise<boolean> {
  const { rows } = await pool.query<{ parent: string | null }>(
    `SELECT pc.parent_project_id AS parent FROM project_code pc
       JOIN records p ON p.id = pc.parent_project_id AND p.account_id = pc.account_id AND p.deleted_at IS NULL
      WHERE pc.project_id = $1 AND pc.account_id = $2`, [projectId, acc]);
  const parent = rows[0]?.parent == null ? null : Number(rows[0].parent);
  return parent !== null && !(await visibleProjectsAmong(viewer, [parent])).has(parent);
}

/** Текущий контрагент проекта и скрыт ли он от смотрящего (rawId используется для защиты от гонки под блокировкой). */
async function currentCounterpartyState(projectId: number, acc: number, viewer: Viewer): Promise<{ rawId: number | null; hidden: boolean }> {
  const { rows } = await pool.query<{ raw: string | number | null; active: string | number | null }>(
    `SELECT r.counterparty_id AS raw, cp.id AS active FROM records r
       LEFT JOIN records cp ON cp.id = r.counterparty_id AND cp.account_id = r.account_id AND cp.deleted_at IS NULL
      WHERE r.id = $1 AND r.account_id = $2`, [projectId, acc]);
  const rawId = rows[0]?.raw == null ? null : Number(rows[0].raw);
  const activeId = rows[0]?.active == null ? null : Number(rows[0].active);
  const hidden = activeId !== null && !(await visibleCounterpartyTitles(viewer, [activeId])).has(activeId);
  return { rawId, hidden };
}

/**
 * Где код проекта, к которому относится запись: проект самой записи, иначе
 * проект её основной доски. null — у записи нет проекта или у проекта настройка
 * не заполнена: карточка задачи тогда ведёт себя как раньше (GitLab #360).
 */
export async function projectCodeOfRecord(recordId: number): Promise<{ codeMode: ProjectCodeMode | null; taskKey: string | null }> {
  const acc = await accountId();
  const { rows } = await pool.query<{ code_mode: ProjectCodeMode | null; task_key: string | null }>(
    `SELECT pc.code_mode, pc.task_key
       FROM records r
       LEFT JOIN LATERAL (
         SELECT b.project_id
           FROM record_locations l
           JOIN boards b ON b.id = l.board_id AND b.account_id = $1
          WHERE l.record_id = r.id AND l.account_id = $1 AND b.project_id IS NOT NULL
          ORDER BY l.is_primary DESC, l.board_id ASC
          LIMIT 1
       ) loc ON true
       JOIN project_code pc
         ON pc.project_id = COALESCE(r.project_id, loc.project_id) AND pc.account_id = $1
      WHERE r.id = $2 AND r.account_id = $1`,
    [acc, recordId]);
  return { codeMode: rows[0]?.code_mode ?? null, taskKey: rows[0]?.task_key ?? null };
}

/** Только «где код» — для мест, которым ключ задач не нужен. */
export async function codeModeOfRecord(recordId: number): Promise<ProjectCodeMode | null> {
  return (await projectCodeOfRecord(recordId)).codeMode;
}
