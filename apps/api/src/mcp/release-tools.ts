// MCP-инструменты релизов продукта (GitLab #453):
//   * list_releases — список релизов по продукту/проекту/статусу;
//   * get_release — карточка релиза, состав задач, прогноз и риски;
//   * create_release — черновик релиза с паспортом и сроком (поддерживает dry_run);
//   * add_task_to_release — добавить задачу(и) в релиз (обязательна причина, если релиз запущен; dry_run);
//   * move_release_task — перенести задачу(и) между релизами или в бэклог (dry_run);
//   * launch_release / close_release — запуск и закрытие релиза со строгой проверкой
//     прав ответственного / администратора / владельца (403 иначе).
import { can } from '../permissions.js';
import { getRecord, type Viewer } from '../records.js';
import {
  MAX_RELEASE_REASON,
  MAX_RELEASE_TASKS,
  MAX_RELEASE_VERSION,
  saveRelease,
  setTaskRelease,
} from '../dev/product-release-actions.js';
import {
  releaseHeads,
  releasesOfTasks,
  type ReleaseHead,
} from '../dev/product-releases.js';
import {
  createRelease,
  productsForRelease,
  readReleaseBuild,
} from '../dev/release-build.js';
import {
  assertReleaseCloseAccess,
  closeReleaseBoard,
  isReleaseCloseQuestion,
  previewReleaseClose,
  type ReleaseCloseOptions,
} from '../dev/release-close.js';
import { readReleaseList } from '../dev/release-list.js';
import {
  MAX_RELEASE_TEXT,
  readReleaseCard,
  startRelease,
  type ReleaseCard,
  type ReleaseState,
} from '../dev/release-passport.js';
import { readReleaseTasks } from '../dev/release-tasks.js';
import { MAX_RELEASE_NAME_LEN } from '../dev/task-resolution.js';
import {
  asObject,
  FORBIDDEN,
  InvalidToolArgs,
  NOT_FOUND,
  optionalBoolean,
  optionalEnum,
  optionalId,
  optionalIdList,
  optionalString,
  requireId,
  requireString,
  type McpTool,
} from './args.js';
import { t as tr } from '@avateam/shared';

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const RELEASE_STATUS_FILTERS = ['draft', 'planned', 'active', 'released', 'archived', 'open'] as const;
type ReleaseStatusFilter = (typeof RELEASE_STATUS_FILTERS)[number];

const OPEN_STATES: ReadonlySet<ReleaseState> = new Set(['draft', 'planned', 'active']);

function assertReleaseStaff(viewer: Viewer): void {
  if (viewer.isStaff === false) {
    throw FORBIDDEN('Релизы доступны только сотрудникам');
  }
}

/**
 * Строгая проверка права запускать и закрывать релиз:
 * ответственный за релиз, управляющий доской (владелец продукта) или администратор/владелец.
 * Любому другому сотруднику или внешнему пользователю возвращаем 403.
 */
function assertReleaseRunPermission(card: ReleaseCard, viewer: Viewer): void {
  assertReleaseStaff(viewer);
  const isAdminOrOwner = viewer.role === 'owner' || viewer.role === 'admin';
  const isResponsible = card.owner?.active === true && card.owner.id === viewer.userId;
  if (!isAdminOrOwner && !isResponsible && !card.canRun) {
    throw FORBIDDEN('Запускать и закрывать релиз может только ответственный за релиз, администратор или владелец');
  }
}

function parseOptionalNullableString(obj: Record<string, unknown>, field: string, maxLen: number): string | null | undefined {
  if (!(field in obj) || obj[field] === undefined) return undefined;
  if (obj[field] === null) return null;
  const raw = optionalString(obj, field);
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (trimmed.length > maxLen) {
    throw new InvalidToolArgs(tr('Поле "{v0}" длиннее {v1} символов', { v0: field, v1: maxLen }), {
      code: 'invalid_args',
      hint: tr('Сократите значение "{v0}" до {v1} символов.', { v0: field, v1: maxLen }),
    });
  }
  return trimmed || null;
}

function parseOptionalNullableDay(obj: Record<string, unknown>, field: string): string | null | undefined {
  if (!(field in obj) || obj[field] === undefined) return undefined;
  if (obj[field] === null) return null;
  const raw = optionalString(obj, field);
  if (!raw || !ISO_DAY.test(raw.trim())) {
    throw new InvalidToolArgs(tr('Поле "{v0}" должно быть датой ГГГГ-ММ-ДД или null', { v0: field }), {
      code: 'invalid_args',
      hint: tr('Передайте дату формата YYYY-MM-DD (например "2026-12-30") или null в поле "{v0}".', { v0: field }),
    });
  }
  return raw.trim();
}

function parseOptionalNullableId(obj: Record<string, unknown>, field: string): number | null | undefined {
  if (!(field in obj) || obj[field] === undefined) return undefined;
  if (obj[field] === null) return null;
  return requireId(obj, field);
}

/** Разрешить релиз по releaseId или boardId; если оба не переданы — ошибка валидации. */
async function resolveReleaseHead(
  obj: Record<string, unknown>,
  viewer: Viewer,
): Promise<ReleaseHead> {
  const releaseId = optionalId(obj, 'releaseId');
  const boardId = optionalId(obj, 'boardId');
  if (releaseId === undefined && boardId === undefined) {
    throw new InvalidToolArgs('Укажите "releaseId" или "boardId" релиза', {
      code: 'missing_field',
      missing: ['releaseId'],
      hint: 'Передайте releaseId (или boardId) из результата list_releases.',
    });
  }
  const heads = releaseId !== undefined
    ? await releaseHeads(viewer, { releaseIds: [releaseId] })
    : await releaseHeads(viewer, { boardIds: [boardId!] });
  const head = heads[0];
  if (!head || (boardId !== undefined && head.boardId !== boardId)) {
    throw NOT_FOUND('Релиз');
  }
  return head;
}

/** Собрать уникальный список id задач из recordId и/или recordIds. */
function requireTaskIds(obj: Record<string, unknown>): number[] {
  const single = optionalId(obj, 'recordId');
  const multi = optionalIdList(obj, 'recordIds');
  const combined = [...(single !== undefined ? [single] : []), ...(multi ?? [])];
  const unique = [...new Set(combined)];
  if (unique.length === 0) {
    throw new InvalidToolArgs('Укажите "recordId" или непустой массив "recordIds"', {
      code: 'missing_field',
      missing: ['recordId'],
      hint: tr('Передайте id задачи в "recordId" или список до {v0} id в "recordIds".', { v0: MAX_RELEASE_TASKS }),
    });
  }
  if (unique.length > MAX_RELEASE_TASKS) {
    throw new InvalidToolArgs(tr('За раз можно передать не более {v0} задач', { v0: MAX_RELEASE_TASKS }), {
      code: 'invalid_args',
      hint: tr('Разбейте список задач на пачки не более {v0} шт.', { v0: MAX_RELEASE_TASKS }),
    });
  }
  return unique;
}

export const releaseTools: McpTool[] = [
  {
    name: 'list_releases',
    description:
      'Список релизов продуктов (экран «Релизы»): состояние (draft/planned/active/released/archived), '
      + 'версия, срок, ответственный, прогресс готовности и прогноз. Фильтры: productId, projectId, status.',
    inputSchema: {
      type: 'object',
      properties: {
        productId: { type: 'integer', minimum: 1, description: 'Фильтр по id продукта' },
        projectId: { type: 'integer', minimum: 1, description: 'Фильтр по id проекта (релизы продукта, куда входит проект)' },
        status: {
          type: 'string',
          enum: [...RELEASE_STATUS_FILTERS],
          description: 'Фильтр по состоянию: draft, planned, active, released, archived или open (все незакрытые)',
        },
      },
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      assertReleaseStaff(viewer);
      const obj = asObject(args ?? {});
      const productId = optionalId(obj, 'productId');
      const projectId = optionalId(obj, 'projectId');
      const status: ReleaseStatusFilter | undefined = optionalEnum(obj, 'status', RELEASE_STATUS_FILTERS);

      const list = await readReleaseList(viewer, projectId ?? productId ?? null);
      let items = list.items;
      if (productId !== undefined) {
        items = items.filter((r) => r.productId === productId);
      }
      if (status !== undefined) {
        items = status === 'open'
          ? items.filter((r) => OPEN_STATES.has(r.state))
          : items.filter((r) => r.state === status);
      }
      return {
        product: list.product,
        items,
        count: items.length,
        creatable: list.creatable,
      };
    },
  },
  {
    name: 'get_release',
    description:
      'Карточка релиза: паспорт (why/audience/success/owner), состояние, готовность по проектам, '
      + 'состав задач (tasks и ушедшие gone), прогноз (forecast), сборка/ёмкость (build) и сводка рисков (risks).',
    inputSchema: {
      type: 'object',
      properties: {
        releaseId: { type: 'integer', minimum: 1, description: 'id релиза (из list_releases)' },
        boardId: { type: 'integer', minimum: 1, description: 'id доски релиза (альтернатива releaseId)' },
        includeTasks: { type: 'boolean', description: 'Включить список задач состава и ушедших задач (по умолчанию true)' },
        includeBuild: { type: 'boolean', description: 'Включить сборку: ёмкость, вехи и внешние блокеры (по умолчанию true)' },
      },
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      assertReleaseStaff(viewer);
      const obj = asObject(args);
      const head = await resolveReleaseHead(obj, viewer);
      const includeTasks = optionalBoolean(obj, 'includeTasks') ?? true;
      const includeBuild = optionalBoolean(obj, 'includeBuild') ?? true;

      const card = await readReleaseCard(viewer, head.boardId);
      if (!card) throw NOT_FOUND('Релиз');

      const [composition, build] = await Promise.all([
        includeTasks ? readReleaseTasks(viewer, head.boardId) : Promise.resolve(null),
        includeBuild && !card.closedAt ? readReleaseBuild(viewer, head.boardId) : Promise.resolve(null),
      ]);

      const tasks = composition?.tasks ?? [];
      const gone = composition?.gone ?? [];
      const forecast = card.forecast ?? build?.capacity.forecast ?? null;
      const forecastSlip = Boolean(card.endsOn && forecast?.p85 && forecast.p85 > card.endsOn);
      const externalBlockersCount = build ? build.parts.filter((p) => p.waits.length > 0).length : 0;

      const risks = {
        missingForLaunch: card.missing,
        forecastSlip,
        forecastP50: forecast?.p50 ?? null,
        forecastP85: forecast?.p85 ?? null,
        endsOn: card.endsOn,
        unestimatedOpenCount: tasks.filter((t) => !t.closed && t.estimate === null).length,
        returnedTasksCount: tasks.filter((t) => t.returns > 0).length,
        scopeCreepAdded: card.changes?.added ?? 0,
        externalBlockersCount,
        closedNotOnProdCount: tasks.filter((t) => t.closed && t.code !== null && !t.code.live).length,
      };

      return {
        release: card,
        tasks,
        gone,
        build,
        forecast,
        risks,
      };
    },
  },
  {
    name: 'create_release',
    description:
      'Создать черновик релиза продукта: доска вех + карточка релиза с версией, целью (goal/why) и сроком (targetDate/endsOn). '
      + 'Поддерживает dry_run=true для проверки прав и готовности продукта без создания.',
    inputSchema: {
      type: 'object',
      properties: {
        productId: { type: 'integer', minimum: 1, description: 'id продукта (проект с отметкой «Сам продукт»)' },
        name: { type: 'string', minLength: 1, maxLength: MAX_RELEASE_NAME_LEN, description: 'Название релиза' },
        version: { type: ['string', 'null'], maxLength: MAX_RELEASE_VERSION, description: 'Версия релиза (например 2.4.0)' },
        goal: { type: ['string', 'null'], maxLength: MAX_RELEASE_TEXT, description: 'Цель релиза (сохраняется в поле паспорта why)' },
        why: { type: ['string', 'null'], maxLength: MAX_RELEASE_TEXT, description: 'Синоним goal: поле паспорта «Зачем»' },
        audience: { type: ['string', 'null'], maxLength: MAX_RELEASE_TEXT, description: 'Поле паспорта «Для кого»' },
        success: { type: ['string', 'null'], maxLength: MAX_RELEASE_TEXT, description: 'Поле паспорта «Как поймём»' },
        targetDate: { type: ['string', 'null'], description: 'Плановый срок релиза ГГГГ-ММ-ДД (синоним endsOn)' },
        endsOn: { type: ['string', 'null'], description: 'Плановый срок релиза ГГГГ-ММ-ДД' },
        ownerId: { type: ['integer', 'null'], minimum: 1, description: 'id ответственного за релиз сотрудника' },
        dry_run: { type: 'boolean', description: 'true — проверить права и готовность продукта без создания (по умолчанию false)' },
      },
      required: ['productId', 'name'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      assertReleaseStaff(viewer);
      const obj = asObject(args);
      const productId = requireId(obj, 'productId');
      const name = requireString(obj, 'name');
      if (name.length > MAX_RELEASE_NAME_LEN) {
        throw new InvalidToolArgs(tr('Название релиза длиннее {v0} символов', { v0: MAX_RELEASE_NAME_LEN }));
      }
      const version = parseOptionalNullableString(obj, 'version', MAX_RELEASE_VERSION);
      const goal = parseOptionalNullableString(obj, 'goal', MAX_RELEASE_TEXT);
      const whyRaw = parseOptionalNullableString(obj, 'why', MAX_RELEASE_TEXT);
      const why = goal !== undefined ? goal : whyRaw;
      const audience = parseOptionalNullableString(obj, 'audience', MAX_RELEASE_TEXT);
      const success = parseOptionalNullableString(obj, 'success', MAX_RELEASE_TEXT);
      const targetDate = parseOptionalNullableDay(obj, 'targetDate');
      const endsOnRaw = parseOptionalNullableDay(obj, 'endsOn');
      const endsOn = targetDate !== undefined ? targetDate : endsOnRaw;
      const ownerId = parseOptionalNullableId(obj, 'ownerId');
      const dryRun = optionalBoolean(obj, 'dry_run') ?? false;

      if (dryRun) {
        const product = (await productsForRelease(viewer, productId))[0];
        if (!product) {
          throw FORBIDDEN('Завести релиз может ответственный за продукт или администратор');
        }
        if (product.gaps.length > 0) {
          throw Object.assign(
            new Error(tr('У продукта не хватает: {v0}. Без этого релиз не завести', { v0: product.gaps.join(', ') })),
            { status: 409, code: 'product_incomplete', missing: product.gaps },
          );
        }
        return {
          dryRun: true,
          productId: product.id,
          productName: product.title,
          name,
          version: version ?? null,
          endsOn: endsOn ?? null,
          why: why ?? null,
          audience: audience ?? null,
          success: success ?? null,
          ownerId: ownerId ?? null,
        };
      }

      const created = await createRelease(
        { productId, name, version: version ?? null, endsOn: endsOn ?? null },
        viewer,
      );
      if (why !== undefined || audience !== undefined || success !== undefined || ownerId !== undefined) {
        await saveRelease(
          created.boardId,
          {
            ...(why !== undefined ? { why } : {}),
            ...(audience !== undefined ? { audience } : {}),
            ...(success !== undefined ? { success } : {}),
            ...(ownerId !== undefined ? { ownerId } : {}),
          },
          viewer,
        );
      }
      const card = await readReleaseCard(viewer, created.boardId);
      return card ?? created;
    },
  },
  {
    name: 'add_task_to_release',
    description:
      'Добавить одну или несколько задач в релиз. Если релиз уже запущен, обязательно укажите причину (reason). '
      + 'Если задача уже в другом открытом релизе — используйте move_release_task. Поддерживает dry_run=true.',
    inputSchema: {
      type: 'object',
      properties: {
        releaseId: { type: 'integer', minimum: 1, description: 'id релиза' },
        boardId: { type: 'integer', minimum: 1, description: 'id доски релиза (альтернатива releaseId)' },
        recordId: { type: 'integer', minimum: 1, description: 'id одной задачи (либо передайте recordIds)' },
        recordIds: {
          type: 'array',
          items: { type: 'integer', minimum: 1 },
          minItems: 1,
          maxItems: MAX_RELEASE_TASKS,
          description: `Список id задач (до ${MAX_RELEASE_TASKS})`,
        },
        reason: {
          type: ['string', 'null'],
          maxLength: MAX_RELEASE_REASON,
          description: 'Причина добавления задачи (обязательна, если релиз уже запущен)',
        },
        dry_run: { type: 'boolean', description: 'true — проверить права и требования без изменений (по умолчанию false)' },
      },
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      assertReleaseStaff(viewer);
      const obj = asObject(args);
      const head = await resolveReleaseHead(obj, viewer);
      const ids = requireTaskIds(obj);
      const reason = parseOptionalNullableString(obj, 'reason', MAX_RELEASE_REASON) ?? null;
      const dryRun = optionalBoolean(obj, 'dry_run') ?? false;

      if (head.closedAt) {
        throw Object.assign(new Error('Релиз уже закрыт'), { status: 409, code: 'release_closed' });
      }

      if (dryRun) {
        if (!(await can('task', viewer.role, 'edit'))) {
          throw FORBIDDEN('Недостаточно прав: редактирование задач запрещено');
        }
        const card = await readReleaseCard(viewer, head.boardId);
        const isLaunched = card?.startedAt != null;
        if (isLaunched && !reason) {
          throw Object.assign(new Error('Релиз уже идёт: укажите, почему добавляете задачу'), {
            status: 400,
            code: 'release_reason_required',
            missing: ['reason'],
            hint: 'Передайте непустую причину добавления задачи в поле "reason".',
          });
        }
        const tasks: Array<{ recordId: number; title: string; currentReleaseId: number | null }> = [];
        const currentMap = await releasesOfTasks(viewer, ids);
        for (const id of ids) {
          const rec = await getRecord(id, viewer);
          if (!rec) throw NOT_FOUND(`Задача #${id}`);
          tasks.push({ recordId: id, title: rec.title, currentReleaseId: currentMap.get(id)?.id ?? null });
        }
        return {
          dryRun: true,
          releaseId: head.id,
          boardId: head.boardId,
          releaseName: head.name,
          isLaunched,
          reason,
          tasks,
        };
      }

      const res = await setTaskRelease(ids, head.id, viewer, {
        move: false,
        fromCard: true,
        reason,
      });
      return {
        ok: true,
        releaseId: head.id,
        boardId: head.boardId,
        recordIds: ids,
        changed: res.changed,
      };
    },
  },
  {
    name: 'move_release_task',
    description:
      'Перенести задачу (или список задач) между релизами либо вернуть в бэклог (targetReleaseId: null). '
      + 'Если целевой релиз уже запущен, обязательна причина (reason). Поддерживает dry_run=true.',
    inputSchema: {
      type: 'object',
      properties: {
        recordId: { type: 'integer', minimum: 1, description: 'id одной задачи (либо передайте recordIds)' },
        recordIds: {
          type: 'array',
          items: { type: 'integer', minimum: 1 },
          minItems: 1,
          maxItems: MAX_RELEASE_TASKS,
          description: `Список id задач (до ${MAX_RELEASE_TASKS})`,
        },
        targetReleaseId: {
          type: ['integer', 'null'],
          minimum: 1,
          description: 'id целевого релиза или null — убрать задачу из релиза в бэклог',
        },
        reason: {
          type: ['string', 'null'],
          maxLength: MAX_RELEASE_REASON,
          description: 'Причина переноса (обязательна при переносе в уже запущенный релиз)',
        },
        dry_run: { type: 'boolean', description: 'true — проверить перенос без изменений (по умолчанию false)' },
      },
      required: ['targetReleaseId'],
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      assertReleaseStaff(viewer);
      const obj = asObject(args);
      const ids = requireTaskIds(obj);
      if (!('targetReleaseId' in obj) || obj.targetReleaseId === undefined) {
        throw new InvalidToolArgs('Поле "targetReleaseId" обязательно (id целевого релиза или null для бэклога)', {
          code: 'missing_field',
          missing: ['targetReleaseId'],
          hint: 'Передайте id целевого релиза или null, чтобы перенести задачу в бэклог.',
        });
      }
      const targetReleaseId = obj.targetReleaseId === null ? null : requireId(obj, 'targetReleaseId');
      const reason = parseOptionalNullableString(obj, 'reason', MAX_RELEASE_REASON) ?? null;
      const dryRun = optionalBoolean(obj, 'dry_run') ?? false;

      let targetHead: ReleaseHead | null = null;
      if (targetReleaseId !== null) {
        targetHead = (await releaseHeads(viewer, { releaseIds: [targetReleaseId] }))[0] ?? null;
        if (!targetHead) throw NOT_FOUND('Целевой релиз');
        if (targetHead.closedAt) {
          throw Object.assign(new Error('Целевой релиз уже закрыт'), { status: 409, code: 'release_closed' });
        }
      }

      if (dryRun) {
        if (!(await can('task', viewer.role, 'edit'))) {
          throw FORBIDDEN('Недостаточно прав: редактирование задач запрещено');
        }
        let isLaunched = false;
        if (targetHead) {
          const card = await readReleaseCard(viewer, targetHead.boardId);
          isLaunched = card?.startedAt != null;
          if (isLaunched && !reason) {
            throw Object.assign(new Error('Релиз уже идёт: укажите, почему добавляете задачу'), {
              status: 400,
              code: 'release_reason_required',
              missing: ['reason'],
              hint: 'Передайте непустую причину переноса в поле "reason".',
            });
          }
        }
        const currentMap = await releasesOfTasks(viewer, ids);
        const tasks: Array<{ recordId: number; title: string; fromReleaseId: number | null }> = [];
        for (const id of ids) {
          const rec = await getRecord(id, viewer);
          if (!rec) throw NOT_FOUND(`Задача #${id}`);
          tasks.push({ recordId: id, title: rec.title, fromReleaseId: currentMap.get(id)?.id ?? null });
        }
        return {
          dryRun: true,
          destination: targetHead ? 'release' : 'backlog',
          targetReleaseId: targetHead?.id ?? null,
          targetReleaseName: targetHead?.name ?? null,
          isLaunched,
          reason,
          tasks,
        };
      }

      const res = await setTaskRelease(ids, targetReleaseId, viewer, {
        move: true,
        fromCard: targetReleaseId !== null,
        reason,
      });
      return {
        ok: true,
        destination: targetReleaseId === null ? 'backlog' : 'release',
        targetReleaseId,
        recordIds: ids,
        changed: res.changed,
      };
    },
  },
  {
    name: 'launch_release',
    description:
      'Запустить релиз: фиксирует стартовый состав и оценки (снимок плана). '
      + 'Строго доступно только ответственному за релиз, владельцу продукта или администратору/владельцу (иначе 403). Поддерживает dry_run=true.',
    inputSchema: {
      type: 'object',
      properties: {
        releaseId: { type: 'integer', minimum: 1, description: 'id релиза' },
        boardId: { type: 'integer', minimum: 1, description: 'id доски релиза (альтернатива releaseId)' },
        dry_run: { type: 'boolean', description: 'true — проверить права и готовность паспорта без запуска (по умолчанию false)' },
      },
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      assertReleaseStaff(viewer);
      const obj = asObject(args);
      const head = await resolveReleaseHead(obj, viewer);
      const dryRun = optionalBoolean(obj, 'dry_run') ?? false;

      const card = await readReleaseCard(viewer, head.boardId);
      if (!card) throw NOT_FOUND('Релиз');
      assertReleaseRunPermission(card, viewer);

      if (dryRun) {
        if (card.closedAt) {
          throw Object.assign(new Error('Релиз уже закрыт'), { status: 409, code: 'release_closed' });
        }
        return {
          dryRun: true,
          releaseId: card.id,
          boardId: card.boardId,
          name: card.name,
          state: card.state,
          alreadyStarted: card.startedAt != null,
          readyToLaunch: card.missing.length === 0,
          missing: card.missing,
          totalTasks: card.total,
          closedTasks: card.closed,
        };
      }

      await startRelease(head.boardId, viewer);
      const updated = await readReleaseCard(viewer, head.boardId);
      return { ok: true, release: updated };
    },
  },
  {
    name: 'close_release',
    description:
      'Закрыть (выпустить) запущенный релиз с переносом незакрытых задач в другой релиз или бэклог (carryoverReleaseId: id | null). '
      + 'Строго доступно только ответственному за релиз, владельцу продукта или администратору/владельцу (иначе 403). '
      + 'Поддерживает dry_run=true для предпросмотра открытых задач и вариантов переноса.',
    inputSchema: {
      type: 'object',
      properties: {
        releaseId: { type: 'integer', minimum: 1, description: 'id релиза' },
        boardId: { type: 'integer', minimum: 1, description: 'id доски релиза (альтернатива releaseId)' },
        carryoverReleaseId: {
          type: ['integer', 'null'],
          minimum: 1,
          description: 'Куда перенести незакрытые задачи проектов продукта: id другого открытого релиза или null (в бэклог)',
        },
        carryoverBoardId: {
          type: ['integer', 'null'],
          minimum: 1,
          description: 'id целевой доски для переноса открытых карточек доски релиза',
        },
        carryoverRelease: {
          type: ['string', 'null'],
          maxLength: 200,
          description: 'Название целевого релиза/доски для переноса открытых карточек',
        },
        forceLeaveOpen: { type: 'boolean', description: 'Оставить открытые карточки на закрытой доске без переноса' },
        goalAchieved: { type: ['boolean', 'null'], description: 'Достигнута ли цель релиза' },
        dry_run: { type: 'boolean', description: 'true — предпросмотр открытых задач и вариантов переноса без закрытия (по умолчанию false)' },
      },
      additionalProperties: false,
    },
    handler: async (args, viewer) => {
      assertReleaseStaff(viewer);
      const obj = asObject(args);
      const head = await resolveReleaseHead(obj, viewer);
      const dryRun = optionalBoolean(obj, 'dry_run') ?? false;

      const card = await readReleaseCard(viewer, head.boardId);
      if (!card) throw NOT_FOUND('Релиз');
      assertReleaseRunPermission(card, viewer);
      await assertReleaseCloseAccess(head.boardId, viewer);

      if (dryRun) {
        const preview = await previewReleaseClose(head.boardId, viewer);
        return { dryRun: true, ...preview };
      }

      const opts: ReleaseCloseOptions = {
        ...('carryoverReleaseId' in obj && obj.carryoverReleaseId !== undefined
          ? { carryoverReleaseId: parseOptionalNullableId(obj, 'carryoverReleaseId') ?? null }
          : {}),
        ...('carryoverBoardId' in obj && obj.carryoverBoardId !== undefined
          ? { carryoverBoardId: parseOptionalNullableId(obj, 'carryoverBoardId') ?? null }
          : {}),
        ...('carryoverRelease' in obj && obj.carryoverRelease !== undefined
          ? { carryoverRelease: parseOptionalNullableString(obj, 'carryoverRelease', 200) ?? null }
          : {}),
        ...(optionalBoolean(obj, 'forceLeaveOpen') !== undefined
          ? { forceLeaveOpen: optionalBoolean(obj, 'forceLeaveOpen') }
          : {}),
        ...('goalAchieved' in obj && obj.goalAchieved !== undefined
          ? { goalAchieved: obj.goalAchieved === null ? null : optionalBoolean(obj, 'goalAchieved') }
          : {}),
      };

      try {
        const result = await closeReleaseBoard(head.boardId, viewer.userId, opts, viewer);
        return { ok: true, releaseId: head.id, ...result };
      } catch (err) {
        if (isReleaseCloseQuestion(err)) {
          throw Object.assign(err, {
            hint: 'Вызовите close_release с dry_run=true, чтобы увидеть открытые задачи и варианты переноса, затем передайте carryoverReleaseId (id или null) / carryoverBoardId.',
          });
        }
        throw err;
      }
    },
  },
];
