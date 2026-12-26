import type { NextFunction, Request, Response } from 'express';
import { t } from '@avateam/shared';
import { findSession, type Role, type SessionUser } from './sessions.js';
import { log } from '../logger.js';
import { runWithAccount } from '../db.js';
import { hasPermissionRole, runWithActorPermissions } from '../permission-context.js';

// Аутентификация по Bearer-токену из заголовка Authorization. Сессия кладётся
// в req.auth — дальше роуты берут accountId/userId оттуда, без заглушек.

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: SessionUser;
    }
  }
}

/** Дочерний логгер модуля аутентификации. */
const lg = log('auth');

/** Достать «сырой» токен из `Authorization: Bearer <token>`. */
function bearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return null;
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  return m ? m[1]!.trim() : null;
}

/** Заполнить req.auth, если токен валиден; иначе пропустить дальше как анонима. */
export async function attachSession(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const token = bearerToken(req);
    if (token) {
      const session = await findSession(token);
      if (session) req.auth = session;
    }
  } catch (err) {
    lg.error({ err }, 'attachSession failed');
  }
  next();
}

/**
 * Viewer из сессии — единственная точка, где он собирается из req.auth.
 *
 * Раньше `{ userId, role }` набивался в сорока с лишним местах вручную. С
 * появлением признака «сотрудник» это означало бы сорок мест, где его можно
 * забыть, причём тихо. Здесь же он один.
 *
 * Вызывать только после requireAuth (или внутри гейта): без сессии — исключение,
 * а не молчаливый аноним, которому что-то достанется по умолчанию.
 */
export function viewerOf(req: Request): { userId: number; role: Role; isStaff: boolean } {
  const auth = req.auth;
  if (!auth) throw Object.assign(new Error(t('Требуется вход')), { status: 401 });
  return { userId: auth.userId, role: auth.role, isStaff: auth.isStaff };
}

/** Жёсткая защита: без валидной сессии — 401. */
export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (!req.auth) {
    res.status(401).json({ error: t('Требуется вход') });
    return;
  }
  next();
}

/**
 * Защита по роли: пропускает только перечисленные роли. 401 без сессии,
 * 403 при недостатке прав. Использовать после requireAuth (или после гейта).
 */
export function requireRole(...roles: Role[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.auth) {
      res.status(401).json({ error: t('Требуется вход') });
      return;
    }
    if (!roles.includes(req.auth.role)) {
      res.status(403).json({ error: t('Недостаточно прав') });
      return;
    }
    const auth = req.auth;
    // Ранние маршруты (например, ключи MCP) стоят до общего tenant-middleware.
    // Проверка ограничивающей роли должна работать и там, иначе администратор
    // смог бы выдать себе новый ключ или снять своё ограничение.
    void runWithAccount(auth.accountId, () => runWithActorPermissions(auth.userId, () => {
      const privileged = !roles.includes('member');
      if (privileged && auth.role !== 'owner' && hasPermissionRole()) {
        res.status(403).json({ error: t('Дополнительная роль не разрешает управление настройками и правами') });
        return;
      }
      next();
    })).catch(next);
  };
}
