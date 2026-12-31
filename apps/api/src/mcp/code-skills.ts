/**
 * Сохранённые навыки MCP Code Mode (таблица `mcp_code_skills`).
 *
 * Позволяют хранить проверенные JavaScript-сценарии на уровне аккаунта и
 * запускать их как из веб-интерфейса (`POST /api/mcp/skills/:id/run`), так и
 * из MCP Code Mode через мост `erp.listSkills` / `erp.runSkill` / `erp.saveSkill`.
 *
 * Инварианты безопасности:
 * - RLS на `mcp_code_skills` изолирует строки по `account_id` через `avateam_app`.
 * - Перед сохранением код проверяется парсером QuickJS (`validateSandboxSyntax`).
 * - Навык в режиме `read_only` не может указывать write-инструменты в `requiredTools`
 *   и мгновенно получает 403 при попытке вызвать write-инструмент в рантайме.
 * - Перед запуском проверяется каждый инструмент из `requiredTools` по `allowedTools`
 *   и `getEditionPlugin().isMcpToolAllowed(...)`.
 * - Глубина вложенных вызовов `erp.runSkill` ограничена (`depth <= 2`).
 */
import { z } from 'zod';
import { t } from '@avateam/shared';
import { pool, type Db } from '../db.js';
import type { Viewer } from '../records.js';
import { displayNameSql } from '../user-name.js';
import { boundedArray } from '../security/bounded-array.js';
import { getEditionPlugin } from '../edition/loader.js';
import { availableMcpTools } from './access-gate.js';
import { MAX_KEY_TOOLS, READ_ONLY_KEY_TOOL_SET } from './key-policy.js';
import { findTool } from './tools.js';
import { toolSupportsDryRun } from './idempotency.js';
import {
  runCodeInSandbox,
  SANDBOX_DEFAULTS,
  validateSandboxSyntax,
  type RunCodeSandboxResult,
  type SandboxSkillHost,
} from './code-sandbox.js';

export type CodeSkillMode = 'read_only' | 'read_write';

export const SKILL_SLUG_RE = /^[a-z0-9][a-z0-9_-]{1,63}$/;
export const MAX_SKILL_CODE_BYTES = SANDBOX_DEFAULTS.maxCodeBytes;
export const MAX_SKILL_DESCRIPTION_LEN = 2000;
export const MAX_SKILL_INPUT_SCHEMA_BYTES = 16 * 1024;
export const MAX_SKILL_NESTING_DEPTH = 2;

export interface HttpError extends Error {
  status: number;
  code?: string;
}

function httpError(status: number, message: string, code?: string): HttpError {
  return Object.assign(new Error(message), { status, ...(code ? { code } : {}) });
}

function isPgUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === '23505';
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const slugSchema = z.string().trim().regex(
  SKILL_SLUG_RE,
  { error: () => t('Slug должен содержать 2–64 символа: строчные латинские буквы, цифры, дефис или подчёркивание, начиная с буквы или цифры') },
);
const titleSchema = z.string().trim()
  .min(1, { error: () => t('Укажите название навыка') })
  .max(160, { error: () => t('Название навыка не должно превышать 160 символов') });
const descriptionSchema = z.string().max(
  MAX_SKILL_DESCRIPTION_LEN,
  { error: () => t('Описание не должно превышать {v0} символов', { v0: MAX_SKILL_DESCRIPTION_LEN }) },
);
const codeSchema = z.string()
  .refine((v) => v.trim().length > 0, { error: () => t('Код навыка не может быть пустым') })
  .refine(
    (v) => Buffer.byteLength(v, 'utf8') <= MAX_SKILL_CODE_BYTES,
    { error: () => t('Размер кода превышает предел {v0} байт', { v0: MAX_SKILL_CODE_BYTES }) },
  );
const inputSchemaValidator = z.record(z.string(), z.unknown()).refine(
  (v) => Buffer.byteLength(JSON.stringify(v), 'utf8') <= MAX_SKILL_INPUT_SCHEMA_BYTES,
  { error: () => t('Схема входных параметров превышает {v0} байт', { v0: MAX_SKILL_INPUT_SCHEMA_BYTES }) },
);
const modeSchema = z.enum(['read_only', 'read_write']);
const requiredToolsSchema = boundedArray(z.string().trim().min(1).max(120), MAX_KEY_TOOLS);

export const createCodeSkillSchema = z.object({
  slug: slugSchema,
  title: titleSchema,
  description: descriptionSchema.optional().default(''),
  code: codeSchema,
  inputSchema: inputSchemaValidator.optional().default({}),
  mode: modeSchema.optional().default('read_only'),
  requiredTools: requiredToolsSchema.optional().default([]),
});

export const updateCodeSkillSchema = z.object({
  slug: slugSchema.optional(),
  title: titleSchema.optional(),
  description: descriptionSchema.optional(),
  code: codeSchema.optional(),
  inputSchema: inputSchemaValidator.optional(),
  mode: modeSchema.optional(),
  requiredTools: requiredToolsSchema.optional(),
}).refine(
  (v) => Object.values(v).some((val) => val !== undefined),
  { error: () => t('Передайте хотя бы одно поле для обновления навыка') },
);

export const runCodeSkillInputSchema = z.object({
  input: z.record(z.string(), z.unknown()).optional().default({}),
  dryRun: z.boolean().optional().default(false),
  timeoutMs: z.number().int().min(100).max(SANDBOX_DEFAULTS.maxTimeoutMs).optional(),
});

export type CreateCodeSkillInput = z.input<typeof createCodeSkillSchema>;
export type UpdateCodeSkillInput = z.input<typeof updateCodeSkillSchema>;

export interface CodeSkill {
  id: number;
  accountId: number;
  slug: string;
  title: string;
  description: string;
  code: string;
  inputSchema: Record<string, unknown>;
  mode: CodeSkillMode;
  requiredTools: string[];
  createdBy: number | null;
  createdByName: string | null;
  updatedBy: number | null;
  updatedByName: string | null;
  runCount: number;
  lastRunAt: string | null;
  createdAt: string;
  updatedAt: string;
  canEdit: boolean;
}

interface SkillRow {
  id: number | string;
  accountId: number | string;
  slug: string;
  title: string;
  description: string;
  code: string;
  inputSchema: Record<string, unknown> | null;
  mode: CodeSkillMode;
  requiredTools: string[] | null;
  createdBy: number | string | null;
  createdByName: string | null;
  updatedBy: number | string | null;
  updatedByName: string | null;
  runCount: number;
  lastRunAt: Date | string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

const SKILL_SELECT_SQL = `
  SELECT s.id, s.account_id AS "accountId", s.slug, s.title, s.description, s.code,
         s.input_schema AS "inputSchema", s.mode, s.required_tools AS "requiredTools",
         s.created_by AS "createdBy", ${displayNameSql('cu')} AS "createdByName",
         s.updated_by AS "updatedBy", ${displayNameSql('uu')} AS "updatedByName",
         s.run_count AS "runCount", s.last_run_at AS "lastRunAt",
         s.created_at AS "createdAt", s.updated_at AS "updatedAt"
    FROM mcp_code_skills s
    LEFT JOIN users cu ON cu.id = s.created_by AND cu.account_id = s.account_id
    LEFT JOIN users uu ON uu.id = s.updated_by AND uu.account_id = s.account_id
`;

/** Проверить идентификатор навыка из параметра пути. */
export function skillIdOf(raw: unknown): number {
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw httpError(400, t('Неверный идентификатор навыка'), 'invalid_skill_id');
  }
  return id;
}

function assertStaff(viewer: Viewer): void {
  if (viewer.isStaff === false) {
    throw httpError(403, t('Навыки Code Mode доступны только сотрудникам'), 'staff_only');
  }
}

/** Править или удалять навык может владелец, администратор или его автор. */
export function canEditSkill(viewer: Viewer, createdBy: number | null): boolean {
  if (viewer.isStaff === false) return false;
  if (viewer.role === 'owner' || viewer.role === 'admin') return true;
  return createdBy !== null && createdBy === viewer.userId;
}

function mapSkillRow(row: SkillRow, viewer?: Viewer): CodeSkill {
  const createdBy = row.createdBy == null ? null : Number(row.createdBy);
  const updatedBy = row.updatedBy == null ? null : Number(row.updatedBy);
  return {
    id: Number(row.id),
    accountId: Number(row.accountId),
    slug: row.slug,
    title: row.title,
    description: row.description ?? '',
    code: row.code,
    inputSchema: isPlainRecord(row.inputSchema) ? row.inputSchema : {},
    mode: row.mode,
    requiredTools: Array.isArray(row.requiredTools) ? row.requiredTools : [],
    createdBy,
    createdByName: row.createdByName ?? null,
    updatedBy,
    updatedByName: row.updatedByName ?? null,
    runCount: Number(row.runCount ?? 0),
    lastRunAt: row.lastRunAt ? new Date(row.lastRunAt).toISOString() : null,
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
    canEdit: viewer ? canEditSkill(viewer, createdBy) : false,
  };
}

function normalizeAndValidateRequiredTools(rawTools: readonly string[], mode: CodeSkillMode): string[] {
  const unique = [...new Set(rawTools.map((name) => name.trim()).filter(Boolean))];
  for (const name of unique) {
    if (!findTool(name)) {
      throw httpError(400, t('Неизвестный инструмент в requiredTools: "{v0}"', { v0: name }), 'skill_unknown_tool');
    }
    if (mode === 'read_only' && !READ_ONLY_KEY_TOOL_SET.has(name)) {
      throw httpError(
        400,
        t('Навык в режиме «Только чтение» не может требовать инструмент записи "{v0}"', { v0: name }),
        'skill_read_only_tool_mismatch',
      );
    }
  }
  return unique;
}

async function assertMaySaveWriteSkill(acc: number, viewer: Viewer): Promise<void> {
  if (viewer.role === 'owner' || viewer.role === 'admin') return;
  const available = await availableMcpTools(acc, viewer.userId);
  const hasWriteTool = [...available].some((name) => !READ_ONLY_KEY_TOOL_SET.has(name));
  if (!hasWriteTool) {
    throw httpError(
      403,
      t('Создание и изменение навыков с записью доступно администратору или сотруднику с правами на инструменты записи'),
      'skill_write_mode_forbidden',
    );
  }
}

/** Проверить, что все requiredTools доступны пользователю по текущей политике MCP (для не-админов). */
async function assertViewerHasRequiredTools(acc: number, viewer: Viewer, requiredTools: readonly string[]): Promise<void> {
  if (!requiredTools.length) return;
  if (viewer.role === 'owner' || viewer.role === 'admin') return;
  const available = await availableMcpTools(acc, viewer.userId);
  const edition = getEditionPlugin();
  const forbidden = requiredTools.filter((name) => !available.has(name) || !edition.isMcpToolAllowed(name));
  if (forbidden.length > 0) {
    throw httpError(
      403,
      t('Навык требует инструменты, недоступные текущему пользователю: {v0}', { v0: forbidden.join(', ') }),
      'skill_tool_forbidden',
    );
  }
}

async function assertValidCodeSyntax(code: string): Promise<void> {
  if (code.includes('\0')) {
    throw httpError(400, t('Код навыка содержит недопустимые нулевые байты'), 'skill_syntax_error');
  }
  const check = await validateSandboxSyntax(code);
  if (!check.ok) {
    throw httpError(400, t('Синтаксическая ошибка в коде навыка: {v0}', { v0: check.error }), 'skill_syntax_error');
  }
}

/** Список навыков аккаунта с флагом `canEdit` для текущего пользователя. */
export async function listCodeSkills(acc: number, viewer: Viewer, db: Db = pool): Promise<CodeSkill[]> {
  assertStaff(viewer);
  const { rows } = await db.query<SkillRow>(
    `${SKILL_SELECT_SQL} WHERE s.account_id = $1 ORDER BY s.updated_at DESC, s.id DESC`,
    [acc],
  );
  return rows.map((r) => mapSkillRow(r, viewer));
}

/** Получить навык по числовому id. */
export async function getCodeSkill(acc: number, id: number, viewer?: Viewer, db: Db = pool): Promise<CodeSkill | null> {
  if (viewer) assertStaff(viewer);
  const { rows } = await db.query<SkillRow>(
    `${SKILL_SELECT_SQL} WHERE s.account_id = $1 AND s.id = $2`,
    [acc, id],
  );
  return rows[0] ? mapSkillRow(rows[0], viewer) : null;
}

/** Получить навык по slug внутри аккаунта. */
export async function getCodeSkillBySlug(acc: number, slug: string, viewer?: Viewer, db: Db = pool): Promise<CodeSkill | null> {
  if (viewer) assertStaff(viewer);
  const { rows } = await db.query<SkillRow>(
    `${SKILL_SELECT_SQL} WHERE s.account_id = $1 AND s.slug = $2`,
    [acc, slug.trim()],
  );
  return rows[0] ? mapSkillRow(rows[0], viewer) : null;
}

/** Создать новый навык Code Mode с проверкой синтаксиса, инструментов и прав на `read_write`. */
export async function createCodeSkill(
  acc: number,
  viewer: Viewer,
  rawInput: CreateCodeSkillInput,
  db: Db = pool,
): Promise<CodeSkill> {
  assertStaff(viewer);
  const parsed = createCodeSkillSchema.parse(rawInput);
  const requiredTools = normalizeAndValidateRequiredTools(parsed.requiredTools, parsed.mode);
  if (parsed.mode === 'read_write') await assertMaySaveWriteSkill(acc, viewer);
  await assertViewerHasRequiredTools(acc, viewer, requiredTools);
  await assertValidCodeSyntax(parsed.code);

  try {
    const inserted = await db.query<{ id: number | string }>(
      `INSERT INTO mcp_code_skills
         (account_id, slug, title, description, code, input_schema, mode, required_tools, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $9)
       RETURNING id`,
      [acc, parsed.slug, parsed.title, parsed.description, parsed.code, JSON.stringify(parsed.inputSchema), parsed.mode, requiredTools, viewer.userId],
    );
    const full = await getCodeSkill(acc, Number(inserted.rows[0]!.id), viewer, db);
    if (!full) throw httpError(500, t('Не удалось загрузить созданный навык'));
    return full;
  } catch (err) {
    if (isPgUniqueViolation(err)) {
      throw httpError(409, t('Навык со slug "{v0}" уже существует', { v0: parsed.slug }), 'skill_slug_conflict');
    }
    throw err;
  }
}

/** Обновить существующий навык Code Mode (автор, администратор или владелец). */
export async function updateCodeSkill(
  acc: number,
  viewer: Viewer,
  id: number,
  rawPatch: UpdateCodeSkillInput,
  db: Db = pool,
): Promise<CodeSkill> {
  assertStaff(viewer);
  const patch = updateCodeSkillSchema.parse(rawPatch);
  const existing = await getCodeSkill(acc, id, viewer, db);
  if (!existing) throw httpError(404, t('Навык не найден'), 'skill_not_found');
  if (!canEditSkill(viewer, existing.createdBy)) {
    throw httpError(403, t('Редактировать навык может только его автор, администратор или владелец'), 'skill_forbidden');
  }

  const nextSlug = patch.slug ?? existing.slug;
  const nextTitle = patch.title ?? existing.title;
  const nextDescription = patch.description ?? existing.description;
  const nextCode = patch.code ?? existing.code;
  const nextInputSchema = patch.inputSchema ?? existing.inputSchema;
  const nextMode = patch.mode ?? existing.mode;
  const nextRequiredTools = normalizeAndValidateRequiredTools(patch.requiredTools ?? existing.requiredTools, nextMode);

  if (nextMode === 'read_write') await assertMaySaveWriteSkill(acc, viewer);
  await assertViewerHasRequiredTools(acc, viewer, nextRequiredTools);
  if (patch.code !== undefined) await assertValidCodeSyntax(nextCode);

  try {
    const updated = await db.query<{ id: number | string }>(
      `UPDATE mcp_code_skills
          SET slug = $3, title = $4, description = $5, code = $6, input_schema = $7::jsonb,
              mode = $8, required_tools = $9, updated_by = $10, updated_at = now()
        WHERE account_id = $1 AND id = $2
        RETURNING id`,
      [acc, id, nextSlug, nextTitle, nextDescription, nextCode, JSON.stringify(nextInputSchema), nextMode, nextRequiredTools, viewer.userId],
    );
    if (!updated.rowCount) throw httpError(404, t('Навык не найден'), 'skill_not_found');
    const full = await getCodeSkill(acc, id, viewer, db);
    if (!full) throw httpError(404, t('Навык не найден'), 'skill_not_found');
    return full;
  } catch (err) {
    if (isPgUniqueViolation(err)) {
      throw httpError(409, t('Навык со slug "{v0}" уже существует', { v0: nextSlug }), 'skill_slug_conflict');
    }
    throw err;
  }
}

/** Удалить навык Code Mode (автор, администратор или владелец). */
export async function deleteCodeSkill(
  acc: number,
  viewer: Viewer,
  id: number,
  db: Db = pool,
): Promise<void> {
  assertStaff(viewer);
  const existing = await getCodeSkill(acc, id, viewer, db);
  if (!existing) {
    throw httpError(404, t('Навык не найден'), 'skill_not_found');
  }
  if (!canEditSkill(viewer, existing.createdBy)) {
    throw httpError(403, t('Удалять навык может только его автор, администратор или владелец'), 'skill_forbidden');
  }
  const deleted = await db.query(
    'DELETE FROM mcp_code_skills WHERE account_id = $1 AND id = $2',
    [acc, id],
  );
  if (!deleted.rowCount) {
    throw httpError(404, t('Навык не найден'), 'skill_not_found');
  }
}

// ─── Выполнение навыков и мост песочницы ─────────────────────────────────────

export interface RunCodeSkillOptions {
  acc: number;
  viewer: Viewer;
  allowedTools: readonly string[];
  callTool: (toolName: string, args: Record<string, unknown>) => Promise<unknown>;
  input?: Record<string, unknown>;
  dryRun?: boolean;
  timeoutMs?: number;
  maxToolCalls?: number;
  depth?: number;
  enableSkillBridge?: boolean;
  db?: Db;
}

export interface RunCodeSkillResult extends RunCodeSandboxResult {
  skill: {
    id: number;
    slug: string;
    title: string;
    mode: CodeSkillMode;
  };
  dryRun: boolean;
}

/**
 * Выполнить навык в QuickJS-WASM песочнице с полным контролем безопасности:
 * - ограничение глубины вложенных навыков (`depth <= 2`);
 * - проверка каждого инструмента из `requiredTools` по `allowedTools` и `edition`;
 * - жёсткий runtime-запрет (403) на write-инструменты для навыков `read_only`;
 * - защита `dryRun` для мутирующих вызовов;
 * - инкремент `run_count` и `last_run_at` только после успешного завершения.
 */
export async function runCodeSkill(
  skill: CodeSkill,
  opts: RunCodeSkillOptions,
): Promise<RunCodeSkillResult> {
  assertStaff(opts.viewer);
  const depth = opts.depth ?? 0;
  if (depth > MAX_SKILL_NESTING_DEPTH) {
    throw httpError(
      400,
      t('Превышена максимальная глубина вложенного вызова навыков ({v0})', { v0: MAX_SKILL_NESTING_DEPTH }),
      'skill_recursion_limit',
    );
  }

  const db = opts.db ?? pool;
  const edition = getEditionPlugin();
  const callerAllowedSet = new Set(opts.allowedTools);

  // Предполётная проверка всех обязательных инструментов навыка.
  for (const reqTool of skill.requiredTools) {
    if (!edition.isMcpToolAllowed(reqTool)) {
      throw httpError(
        403,
        t('Инструмент "{v0}", требуемый навыком "{v1}", недоступен в текущей редакции', { v0: reqTool, v1: skill.slug }),
        'edition_capability_required',
      );
    }
    if (!callerAllowedSet.has(reqTool)) {
      throw httpError(
        403,
        t('Недостаточно прав для запуска навыка "{v0}": отсутствует доступ к инструменту "{v1}"', { v0: skill.slug, v1: reqTool }),
        'skill_missing_tool',
      );
    }
    if (skill.mode === 'read_only' && !READ_ONLY_KEY_TOOL_SET.has(reqTool)) {
      throw httpError(
        403,
        t('Навык в режиме «Только чтение» не может вызывать инструмент записи "{v0}"', { v0: reqTool }),
        'skill_read_only_violation',
      );
    }
  }

  // Эффективный список инструментов для `erp.tools` внутри песочницы.
  const effectiveAllowedTools = [...new Set(opts.allowedTools)].filter(
    (name) =>
      edition.isMcpToolAllowed(name)
      && (skill.mode === 'read_write' || READ_ONLY_KEY_TOOL_SET.has(name)),
  );
  const dryRun = Boolean(opts.dryRun);

  const hostErrorBox: { err: HttpError | null } = { err: null };
  const recordHostError = (err: HttpError): HttpError => {
    hostErrorBox.err = err;
    return err;
  };

  const guardedCallTool = async (toolName: string, args: Record<string, unknown>): Promise<unknown> => {
    const tool = findTool(toolName);
    if (!tool) {
      throw recordHostError(httpError(404, t('Инструмент не найден: {v0}', { v0: toolName }), 'tool_not_found'));
    }
    if (!edition.isMcpToolAllowed(toolName)) {
      throw recordHostError(
        httpError(403, t('Инструмент "{v0}" недоступен в текущей редакции', { v0: toolName }), 'edition_capability_required'),
      );
    }
    if (skill.mode === 'read_only' && !READ_ONLY_KEY_TOOL_SET.has(toolName)) {
      throw recordHostError(
        httpError(
          403,
          t('Навык в режиме «Только чтение» не может вызывать инструмент записи "{v0}"', { v0: toolName }),
          'skill_read_only_violation',
        ),
      );
    }
    if (!callerAllowedSet.has(toolName)) {
      throw recordHostError(
        httpError(403, t('Инструмент "{v0}" не разрешён для текущего запуска', { v0: toolName }), 'tool_not_allowed'),
      );
    }
    if (dryRun && !READ_ONLY_KEY_TOOL_SET.has(toolName)) {
      if (toolSupportsDryRun(tool.inputSchema)) {
        return opts.callTool(toolName, { ...args, dry_run: true });
      }
      return {
        dryRun: true,
        skipped: true,
        tool: toolName,
        args,
        message: t('Пробный прогон (dryRun): мутирующий инструмент "{v0}" пропущен', { v0: toolName }),
      };
    }
    return opts.callTool(toolName, args);
  };

  // При вложенном запуске навыков read_only-навык не может повысить права через дочерний навык
  // или сохранить новый навык.
  const nestedBridge = opts.enableSkillBridge
    ? createMcpSkillBridge({
      acc: opts.acc,
      viewer: opts.viewer,
      allowedTools: effectiveAllowedTools,
      callTool: guardedCallTool,
      dryRun,
      timeoutMs: opts.timeoutMs,
      maxToolCalls: opts.maxToolCalls,
      allowSave: false,
      depth,
      db,
      onError: (err) => {
        if (err && typeof err === 'object' && typeof (err as { status?: unknown }).status === 'number') {
          hostErrorBox.err = err as HttpError;
        }
      },
    })
    : undefined;

  let sandboxResult: RunCodeSandboxResult;
  try {
    sandboxResult = await runCodeInSandbox({
      code: skill.code,
      allowedToolNames: effectiveAllowedTools,
      callTool: guardedCallTool,
      skills: nestedBridge,
      input: opts.input ?? {},
      timeoutMs: opts.timeoutMs,
      maxToolCalls: opts.maxToolCalls,
    });
  } catch (err) {
    if (hostErrorBox.err && err instanceof Error && err.message.includes(hostErrorBox.err.message)) {
      throw hostErrorBox.err;
    }
    throw err;
  }

  if (!dryRun) {
    await db.query(
      `UPDATE mcp_code_skills
          SET run_count = run_count + 1,
              last_run_at = now()
        WHERE account_id = $1 AND id = $2`,
      [opts.acc, skill.id],
    );
  }

  return {
    skill: {
      id: skill.id,
      slug: skill.slug,
      title: skill.title,
      mode: skill.mode,
    },
    dryRun,
    ...sandboxResult,
  };
}

/** Выполнить навык по числовому id. */
export async function runCodeSkillById(
  id: number,
  opts: RunCodeSkillOptions,
): Promise<RunCodeSkillResult> {
  const skill = await getCodeSkill(opts.acc, id, opts.viewer, opts.db);
  if (!skill) {
    throw httpError(404, t('Навык не найден'), 'skill_not_found');
  }
  return runCodeSkill(skill, opts);
}

/** Выполнить навык по slug. */
export async function runCodeSkillBySlug(
  slug: string,
  opts: RunCodeSkillOptions,
): Promise<RunCodeSkillResult> {
  const normalized = slug.trim();
  if (!SKILL_SLUG_RE.test(normalized)) {
    throw httpError(400, t('Некорректный slug навыка: "{v0}"', { v0: slug }), 'invalid_skill_slug');
  }
  const skill = await getCodeSkillBySlug(opts.acc, normalized, opts.viewer, opts.db);
  if (!skill) {
    throw httpError(404, t('Навык "{v0}" не найден', { v0: normalized }), 'skill_not_found');
  }
  return runCodeSkill(skill, opts);
}

export interface McpSkillBridgeContext {
  acc: number;
  viewer: Viewer;
  allowedTools: readonly string[];
  callTool: (toolName: string, args: Record<string, unknown>) => Promise<unknown>;
  dryRun?: boolean;
  timeoutMs?: number;
  maxToolCalls?: number;
  /** По умолчанию true; можно выключить для строго read-only сессий (например, AI-ассистент). */
  allowSave?: boolean;
  /** Текущая глубина вложенности (0 для внешнего вызова). */
  depth?: number;
  db?: Db;
  /** Внутренний колбэк для проброса структурированных HTTP-ошибок наружу из вложенного вызова. */
  onError?: (err: unknown) => void;
}

/** Есть ли среди разрешённых ключу инструментов хотя бы один известный write-инструмент. */
export function hasWriteKeyTool(allowedTools: readonly string[]): boolean {
  return allowedTools.some((toolName) => Boolean(findTool(toolName)) && !READ_ONLY_KEY_TOOL_SET.has(toolName));
}

/**
 * Собрать хост-мост навыков (`SandboxSkillHost`) для `runCodeInSandbox` в MCP Code Mode.
 * Возвращает `listSkills`, `runSkill` и (если `allowSave !== false` и у ключа есть write-инструменты) `saveSkill`.
 */
export function createMcpSkillBridge(ctx: McpSkillBridgeContext): SandboxSkillHost {
  const db = ctx.db ?? pool;
  const currentDepth = ctx.depth ?? 0;
  const callerHasWrite = hasWriteKeyTool(ctx.allowedTools);
  const canSave = ctx.allowSave !== false && callerHasWrite;

  const host: SandboxSkillHost = {
    listSkills: async () => {
      const edition = getEditionPlugin();
      const allowedSet = new Set(ctx.allowedTools);
      const skills = await listCodeSkills(ctx.acc, ctx.viewer, db);
      return skills.map((s) => ({
        id: s.id,
        slug: s.slug,
        title: s.title,
        description: s.description,
        mode: s.mode,
        requiredTools: s.requiredTools,
        inputSchema: s.inputSchema,
        runCount: s.runCount,
        lastRunAt: s.lastRunAt,
        canEdit: s.canEdit && canSave && s.requiredTools.every((toolName) => allowedSet.has(toolName) && edition.isMcpToolAllowed(toolName)),
        runnable: s.requiredTools.every((toolName) => allowedSet.has(toolName) && edition.isMcpToolAllowed(toolName)),
      }));
    },
    runSkill: async (slug, input) => {
      try {
        const res = await runCodeSkillBySlug(slug, {
          acc: ctx.acc,
          viewer: ctx.viewer,
          allowedTools: ctx.allowedTools,
          callTool: ctx.callTool,
          input,
          dryRun: ctx.dryRun,
          timeoutMs: ctx.timeoutMs,
          maxToolCalls: ctx.maxToolCalls,
          depth: currentDepth + 1,
          enableSkillBridge: true,
          db,
        });
        return {
          skill: res.skill,
          dryRun: res.dryRun,
          result: res.result,
          logs: res.logs,
          stats: res.stats,
        };
      } catch (err) {
        ctx.onError?.(err);
        throw err;
      }
    },
  };

  if (canSave) {
    host.saveSkill = async (payload) => {
      try {
        assertStaff(ctx.viewer);
        if (!hasWriteKeyTool(ctx.allowedTools)) {
          throw httpError(
            403,
            t('Текущий ключ имеет права только на чтение и не может сохранять или изменять навыки'),
            'skill_write_mode_forbidden',
          );
        }
        const parsed = createCodeSkillSchema.parse(payload);
        const normalizedTools = normalizeAndValidateRequiredTools(parsed.requiredTools, parsed.mode);
        const allowedSet = new Set(ctx.allowedTools);
        const edition = getEditionPlugin();
        const disallowedRequested = normalizedTools.filter(
          (toolName) => !allowedSet.has(toolName) || !edition.isMcpToolAllowed(toolName),
        );
        if (disallowedRequested.length > 0) {
          throw httpError(
            403,
            t('Текущий ключ не разрешает инструменты, указанные в requiredTools: {v0}', { v0: disallowedRequested.join(', ') }),
            'skill_tool_forbidden',
          );
        }
        await assertValidCodeSyntax(parsed.code);

        if (ctx.dryRun) {
          return {
            dryRun: true,
            skipped: true,
            action: 'saveSkill',
            slug: parsed.slug,
            title: parsed.title,
            mode: parsed.mode,
          };
        }

        const existing = await getCodeSkillBySlug(ctx.acc, parsed.slug, ctx.viewer, db);
        if (existing) {
          const disallowedExisting = existing.requiredTools.filter(
            (toolName) => !allowedSet.has(toolName) || !edition.isMcpToolAllowed(toolName),
          );
          if (disallowedExisting.length > 0) {
            throw httpError(
              403,
              t('Текущий ключ не может перезаписать навык с более широкими правами ({v0})', { v0: disallowedExisting.join(', ') }),
              'skill_tool_forbidden',
            );
          }
        }
        const saved = existing
          ? await updateCodeSkill(ctx.acc, ctx.viewer, existing.id, parsed, db)
          : await createCodeSkill(ctx.acc, ctx.viewer, parsed, db);

        return {
          id: saved.id,
          slug: saved.slug,
          title: saved.title,
          mode: saved.mode,
          requiredTools: saved.requiredTools,
          updatedAt: saved.updatedAt,
        };
      } catch (err) {
        ctx.onError?.(err);
        throw err;
      }
    };
  }

  return host;
}
