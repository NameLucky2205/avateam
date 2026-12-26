import express, { type Request, type Response } from 'express';
import {
  localizeFieldName,
  localizeFieldPlaceholder,
  localizeFieldSetName,
  localizeListOptionLabel,
  localizeObjectTypeName,
  localizeStatusName,
  localizeTeamName,
  t,
  withoutRetiredFields,
  type Locale,
} from '@avateam/shared';
import type { Role } from '../auth/sessions.js';
import { requestLocale } from '../client-locale.js';
import { pool } from '../db.js';
import { getObjectTypeByKey, listObjectTypes, type ObjectType } from '../metamodel.js';
import { hasPermissionRole } from '../permission-context.js';
import {
  can,
  hiddenFieldKeys,
  viewableObjectTypeIds,
  withoutHiddenFields,
} from '../permissions.js';
import { listTeams } from '../teams.js';
import { listViews } from '../views.js';
import { wrap } from './shared.js';

/**
 * Владелец и администратор без ограничивающей именованной роли могут
 * запрашивать полный список типов объектов (?includeAll=1) для конструкторов
 * метамодели и матрицы прав.
 */
export function canIncludeAllObjectTypes(role: Role): boolean {
  return role === 'owner' || (role === 'admin' && !hasPermissionRole());
}

function localizeFieldOptions(options: unknown, locale: Locale): unknown {
  if (!options || typeof options !== 'object' || Array.isArray(options)) return options;
  const opts = options as Record<string, unknown>;
  let changed = false;

  let nextPlaceholder = opts.placeholder;
  if (typeof opts.placeholder === 'string') {
    const localized = localizeFieldPlaceholder(opts.placeholder, locale);
    if (localized !== opts.placeholder) {
      nextPlaceholder = localized;
      changed = true;
    }
  }

  let nextOptions = opts.options;
  if (Array.isArray(opts.options)) {
    let arrChanged = false;
    const mapped = opts.options.map((item) => {
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        const entry = item as Record<string, unknown>;
        if (typeof entry.label === 'string') {
          const localizedLabel = localizeListOptionLabel(entry.label, locale);
          if (localizedLabel !== entry.label) {
            arrChanged = true;
            return { ...entry, label: localizedLabel };
          }
        }
      }
      return item;
    });
    if (arrChanged) {
      nextOptions = mapped;
      changed = true;
    }
  }

  if (!changed) return options;
  return {
    ...opts,
    ...(typeof opts.placeholder === 'string' ? { placeholder: nextPlaceholder } : {}),
    ...(Array.isArray(opts.options) ? { options: nextOptions } : {}),
  };
}

function localizeObjectTypeSummary<T extends { key: string; name: string }>(ot: T, locale: Locale): T {
  const name = localizeObjectTypeName(ot.key, ot.name, locale);
  return name === ot.name ? ot : { ...ot, name };
}

function localizeObjectTypeDetail(ot: ObjectType, locale: Locale): ObjectType {
  return {
    ...ot,
    name: localizeObjectTypeName(ot.key, ot.name, locale),
    statuses: ot.statuses.map((s) => ({
      ...s,
      name: localizeStatusName(s.key, s.name, ot.key, locale),
    })),
    fields: ot.fields.map((f) => ({
      ...f,
      name: localizeFieldName(f.key, f.name, ot.key, locale),
      set_name: localizeFieldSetName(f.set_name, locale),
      options: localizeFieldOptions(f.options, locale),
    })),
  };
}

function localizeTeam<T extends { name: string }>(team: T, locale: Locale): T {
  const name = localizeTeamName(team.name, locale);
  return name === team.name ? team : { ...team, name };
}

/**
 * GET /api/bootstrap — стартовые данные: только доступные роли типы объектов,
 * команды и сохранённые фильтры активного раздела.
 */
export async function handleBootstrap(req: Request, res: Response): Promise<void> {
  const typeKey = typeof req.query.type === 'string' ? req.query.type : '';
  const locale = requestLocale();
  const [allTypes, allowedIds, rawTeams, rawViews] = await Promise.all([
    listObjectTypes(),
    viewableObjectTypeIds(req.auth!.role),
    listTeams().catch(() => []),
    typeKey ? listViews(req.auth!.userId, typeKey).catch(() => []) : Promise.resolve([]),
  ]);
  const allowed = new Set(allowedIds);
  const objectTypes = allTypes
    .filter((ot) => allowed.has(ot.id))
    .map((ot) => localizeObjectTypeSummary(ot, locale));
  const teams = rawTeams.map((team) => localizeTeam(team, locale));
  const views = !typeKey || objectTypes.some((ot) => ot.key === typeKey) ? rawViews : [];

  res.json({ objectTypes, teams, views });
}

/**
 * GET /api/object-types — список типов объектов, доступных роли на просмотр.
 * С ?includeAll=1 неограниченный owner/admin получает все типы (конструкторы)
 * с исходными названиями из БД без локализации.
 */
export async function handleListObjectTypes(req: Request, res: Response): Promise<void> {
  const includeAll = req.query.includeAll === '1' && canIncludeAllObjectTypes(req.auth!.role);
  if (includeAll) {
    res.json(await listObjectTypes());
    return;
  }
  const locale = requestLocale();
  const [allTypes, allowedIds] = await Promise.all([
    listObjectTypes(),
    viewableObjectTypeIds(req.auth!.role),
  ]);
  const allowed = new Set(allowedIds);
  res.json(
    allTypes
      .filter((ot) => allowed.has(ot.id))
      .map((ot) => localizeObjectTypeSummary(ot, locale)),
  );
}

/**
 * GET /api/object-types/:key — метамодель типа с учётом прав на просмотр типа
 * и скрытых полей (кроме ?includeAll=1 для неограниченного owner/admin, где
 * возвращаются исходные названия из БД для конструктора метамодели).
 */
export async function handleGetObjectType(req: Request, res: Response): Promise<void> {
  const ot = await getObjectTypeByKey(String(req.params.key));
  if (!ot) {
    res.status(404).json({ error: t('Тип объекта не найден') });
    return;
  }
  const includeAll = req.query.includeAll === '1' && canIncludeAllObjectTypes(req.auth!.role);
  if (!includeAll && !(await can(ot.id, req.auth!.role, 'view'))) {
    res.status(403).json({ error: t('Недостаточно прав для просмотра этого типа объектов') });
    return;
  }
  // Скрытые от роли поля из описания типа убираем (жучок №237): по нему
  // карточка рисует подписи и редакторы, а конструктор отчётов и фильтры —
  // списки полей. Иначе скрытое поле оставалось подписью «—» и пустым вводом.
  const visible = withoutHiddenFields(ot, await hiddenFieldKeys(ot.id, req.auth!.role));
  // Поле, выведенное из употребления (options.retired, «Прогресс, %» проекта —
  // 0212), не показывают ни карточка, ни списки, ни фильтры и отчёты: всё это
  // строится по этому описанию. Видит его только конструктор полей (?retired=1),
  // иначе вернуть поле в работу было бы негде.
  const shown = req.query.retired === '1' ? visible : withoutRetiredFields(visible);
  const localized = includeAll ? shown : localizeObjectTypeDetail(shown, requestLocale());
  // Право удаления у смотрящего: список предлагает «Удалить» или «Поставить
  // на удаление» по нему, а не по роли (жучки №163, №172).
  res.json({ ...localized, canDelete: await can(ot.id, req.auth!.role, 'delete') });
}

export interface ObjectTypeTransitionItem {
  id: number;
  fromStatusKey: string | null;
  toStatusKey: string;
  requireComment: boolean;
  allowedRoles: string[] | null;
  allowed: boolean;
}

/**
 * GET /api/object-types/:key/transitions — граф переходов статусов для типа объекта (#244).
 * Доступен любому авторизованному пользователю с правом просмотра типа (не только admin),
 * каждый переход размечен флагом `allowed` для роли текущего пользователя.
 */
export async function handleGetObjectTypeTransitions(req: Request, res: Response): Promise<void> {
  const ot = await getObjectTypeByKey(String(req.params.key));
  if (!ot) {
    res.status(404).json({ error: t('Тип объекта не найден') });
    return;
  }
  const includeAll = req.query.includeAll === '1' && canIncludeAllObjectTypes(req.auth!.role);
  if (!includeAll && !(await can(ot.id, req.auth!.role, 'view'))) {
    res.status(403).json({ error: t('Недостаточно прав для просмотра этого типа объектов') });
    return;
  }
  if (!ot.status_set_id) {
    res.json({ hasGraph: false, transitions: [] });
    return;
  }
  const role = req.auth!.role;
  const rows = (await pool.query<{
    id: string | number;
    fromStatusKey: string | null;
    toStatusKey: string;
    requireComment: boolean;
    allowedRoles: string[] | null;
  }>(
    `SELECT t.id, fs.key AS "fromStatusKey", ts.key AS "toStatusKey",
            t.require_comment AS "requireComment", t.allowed_roles AS "allowedRoles"
       FROM status_transitions t
       JOIN statuses ts ON ts.id = t.to_status_id
       LEFT JOIN statuses fs ON fs.id = t.from_status_id
      WHERE t.status_set_id = $1
      ORDER BY t.id`,
    [ot.status_set_id],
  )).rows;
  const transitions: ObjectTypeTransitionItem[] = rows.map((row) => {
    const allowedRoles = row.allowedRoles ?? null;
    const allowed = !allowedRoles || allowedRoles.length === 0 || allowedRoles.includes(role);
    return {
      id: Number(row.id),
      fromStatusKey: row.fromStatusKey ?? null,
      toStatusKey: row.toStatusKey,
      requireComment: Boolean(row.requireComment),
      allowedRoles,
      allowed,
    };
  });
  res.json({ hasGraph: transitions.length > 0, transitions });
}

export const bootstrapRouter: express.Router = express.Router();
bootstrapRouter.get('/bootstrap', wrap(handleBootstrap));
bootstrapRouter.get('/object-types', wrap(handleListObjectTypes));
bootstrapRouter.get('/object-types/:key', wrap(handleGetObjectType));
bootstrapRouter.get('/object-types/:key/transitions', wrap(handleGetObjectTypeTransitions));
