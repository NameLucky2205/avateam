// Ограничение доступа по разделам интерфейса.
//
// users.sections: NULL — все разделы; массив ключей — только перечисленные.
// Владельца ограничения не касаются: аккаунт должен оставаться управляемым,
// иначе владелец способен запереть сам себя.
//
// Раздел закрывается НА МАРШРУТАХ, а не только в меню. Спрятанный пункт — это
// не ограничение доступа: администратор считал бы, что закрыл сотруднику почту,
// а тот открывал бы её прямым запросом. Каталог разделов и разбор пути общий
// с интерфейсом (@avateam/shared/sections).

import type { NextFunction, Request, Response } from 'express';
import { sectionOfApiPath, normalizeSections, t } from '@avateam/shared';
import { pool, bypassQuery } from './db.js';
import { log } from './logger.js';

const lg = log('sections');

/** Набор разделов пользователя: null — ограничений нет. */
export type UserSections = string[] | null;

/**
 * Разделы пользователя из БД. Владелец не ограничивается никогда, поэтому для
 * него всегда null. Незнакомые ключи отбрасываются: набор с опечаткой не должен
 * превращаться ни в «всё разрешено», ни в «ничего не разрешено» по чужому ключу.
 */
export async function sectionsOfUser(userId: number): Promise<UserSections> {
  const row = (await pool.query(
    'SELECT role, sections FROM users WHERE id = $1',
    [userId]
  )).rows[0] as { role: string; sections: unknown } | undefined;
  if (!row) return null;
  if (row.role === 'owner') return null;
  if (!Array.isArray(row.sections)) return null;

  const keys = row.sections.filter((s): s is string => typeof s === 'string');
  return normalizeSections(keys);
}

/**
 * Тот же набор, но читаемый без контекста аккаунта — для входа.
 *
 * На `/auth/login` контекста ещё нет: RLS не отдавала строку пользователя,
 * `sectionsOfUser` возвращала null, и это значило «открыто всё». Сразу после
 * входа человек с ограничениями видел в меню закрытые разделы, а панели
 * «Обзора» звали чужие маршруты и ловили 403 — до первого обновления страницы,
 * когда `/auth/me` отдавал настоящий набор. Пользователь тут уже опознан по
 * логину и паролю, поэтому чтение в обход RLS законно.
 */
export async function sectionsOfUserAtLogin(userId: number): Promise<UserSections> {
  const row = (await bypassQuery(
    'SELECT role, sections FROM users WHERE id = $1',
    [userId]
  )).rows[0] as { role: string; sections: unknown } | undefined;
  if (!row) return null;
  if (row.role === 'owner') return null;
  if (!Array.isArray(row.sections)) return null;
  return normalizeSections(row.sections.filter((s): s is string => typeof s === 'string'));
}

/** Открыт ли раздел этому набору. null-набор — открыто всё. */
export function sectionAllowed(sections: UserSections, section: string): boolean {
  return sections === null || sections.includes(section);
}

/**
 * Гейт разделов. Ставится ПОСЛЕ requireAuth: без сессии решать нечего.
 * Пути, не принадлежащие ни одному разделу (записи, справочники, поиск,
 * уведомления), проходят без изменений.
 *
 * Если права не удалось прочитать, запрос не проходит дальше: иначе при
 * временной ошибке БД закрытый администратором раздел оказался бы открыт.
 */
export async function sectionGate(req: Request, res: Response, next: NextFunction): Promise<void> {
  const auth = req.auth;
  if (!auth) { next(); return; }

  // Express маршрутизирует пути без учёта регистра — нормализуем путь до проверки раздела (#587).
  const section = sectionOfApiPath(req.path.toLowerCase());
  if (!section) { next(); return; }

  try {
    const sections = await sectionsOfUser(auth.userId);
    if (!sectionAllowed(sections, section)) {
      res.status(403).json({ error: t('Раздел закрыт администратором') });
      return;
    }
  } catch (err) {
    lg.error({ err, userId: auth.userId, path: req.path }, 'не удалось прочитать разделы пользователя');
    next(err);
    return;
  }
  next();
}
