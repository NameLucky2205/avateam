import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  hasCapability,
  localizePermissionRoleName,
  normalizeLocale,
  t,
  type AvatarDisplaySize,
} from '@avateam/shared';
import {
  CLIENT_LOCALE_HEADER,
  defaultServerCurrency,
  defaultServerLocale,
  requestLocale,
} from '../client-locale.js';
import { bypassQuery, runWithAccount } from '../db.js';
import { DUMMY_PASSWORD_HASH, MAX_PASSWORD_LENGTH, verifyPassword, hashPassword, needsRehash } from './password.js';
import { deleteSession } from './sessions.js';
import { avatarMetadata } from '../user-avatar-meta.js';
import { getOwnProfile, ownProfilePatchSchema, patchOwnProfile } from '../user-profile.js';
import { beginTwoFactor, confirmTwoFactor, disableTwoFactor, finishPasswordLogin, twoFactorStatus } from './two-factor.js';
import {
  listOwnSessions, revokeOtherSessions, revokeOwnSession, type RequestMeta,
} from './session-admin.js';
import { requireAuth } from './middleware.js';
import { createSignupRequest } from '../signup-requests.js';
import {
  clientIp,
  accountKeys,
  isAccountThrottled,
  isIpAllowed,
  isLoginRateLimited,
  recordAuthEvent,
} from '../security/login-guard.js';
import { makeLimiter } from '../security/rate-limit.js';
import { getEditionPlugin } from '../edition/loader.js';
import { canSeeFinance } from '../finance/config.js';
import { log } from '../logger.js';
import { sectionsOfUser, sectionsOfUserAtLogin } from '../sections.js';

export const authRouter: express.Router = express.Router();

/** Дочерний логгер auth-модуля (для best-effort ре-хеша пароля при входе). */
const lg = log('auth');

// Rate-limit заявок на регистрацию: не более 10 с одного IP за 15 минут —
// анти-абьюз массовой подачи. Логин НЕ трогаем: у него собственный login-guard
// (isLoginRateLimited по IP и isAccountThrottled по учётной записи).
const signupLimiter = makeLimiter(15 * 60_000, 10);
// Смена пароля требует текущий пароль, то есть это ещё одна точка его подбора:
// ограничиваем так же, как заявки.
const passwordLimiter = makeLimiter(15 * 60_000, 10);
const profileLimiter = makeLimiter(60_000, 30);
/** Минимальная длина пароля — та же, что у администратора при заведении. */
const PASSWORD_MIN_LEN = 10;

const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => { fn(req, res).catch(next); };

/** POST /api/auth/login — { login, password } → { token, user }. */
authRouter.post('/auth/login', wrap(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const login = typeof req.body?.login === 'string' ? req.body.login.trim() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!login || !password) return res.status(400).json({ error: t('Нужны логин и пароль') });

  // Контекст для аудита/проверок (IP с учётом IPv4-mapped IPv6, user-agent).
  const ip = clientIp(req);
  const userAgent = req.headers['user-agent'] ?? null;

  // Шаг 1: rate-limit ДО проверки пароля. Слишком много неудач с этого IP за
  // окно → временная блокировка (фиксируем 'locked', отдаём 429).
  if (await isLoginRateLimited(login, ip)) {
    await recordAuthEvent('locked', { login, ip, userAgent });
    return res.status(429).json({ error: t('Слишком много попыток входа, попробуйте позже') });
  }

  // Multi-tenant: логин ещё не знает аккаунт → ищем пользователя по login через ВСЕ
  // аккаунты (bypass RLS) и берём его account_id для сессии/гвардов.
  // Вход и по логину, и по e-mail: люди регулярно вводят почту вместо логина
  // (реальный случай — user@example.com вместо user) и решают, что пароль не работает.
  const user = (
    await bypassQuery(
      `SELECT u.id, u.account_id, u.login, u.email, (u.name || ' ' || u.surname) AS name, u.password_hash, u.status, u.role,
              u.is_staff, u.avatar_hash, u.avatar_version, u.avatar_display_size,
              u.permission_role_id, pr.key AS permission_role_key, pr.name AS permission_role_name,
              u.locale
         FROM users u
         LEFT JOIN permission_roles pr ON pr.id = u.permission_role_id AND pr.account_id = u.account_id
        WHERE (lower(u.login) = lower($1) OR (u.email IS NOT NULL AND lower(u.email) = lower($1)))
          AND u.type = 'user'
        ORDER BY (lower(u.login) = lower($1)) DESC, (u.status = 'active') DESC, u.id LIMIT 1`,
      [login]
    )
  ).rows[0] as {
    id: number; account_id: number; login: string; email: string | null; name: string;
    password_hash: string | null; status: string; role: string; is_staff?: boolean;
    avatar_hash?: string | null; avatar_version?: number; avatar_display_size?: AvatarDisplaySize;
    permission_role_id?: number | null; permission_role_key?: string | null; permission_role_name?: string | null;
    locale?: string | null;
  } | undefined;
  // Аккаунт для аудита при НЕИЗВЕСТНОМ логине — тоже через bypass: metamodel
  // accountId() на публичном роуте (без ALS-контекста) упирается в RLS и
  // роняет вход 500-кой вместо честного 401.
  const acc = user?.account_id
    ?? ((await bypassQuery('SELECT id FROM accounts ORDER BY id LIMIT 1')).rows[0]?.id as number | undefined)
    ?? 0;

  // Шаг 1б (#201): подбор одной учётной записи с многих адресов. Проверка до
  // пароля и для несуществующего логина тоже — 429 не выдаёт, есть ли учётка.
  if (await isAccountThrottled(accountKeys(login, user?.login, user?.email), ip)) {
    await recordAuthEvent('locked', { login, ip, accountId: acc, userAgent, details: { scope: 'account' } });
    return res.status(429).json({ error: t('Слишком много попыток входа, попробуйте позже') });
  }

  // Единый ответ и выровненное время проверки (scrypt) для «нет пользователя»,
  // «неактивен» и «неверный пароль» — не раскрываем существование логина по таймингу.
  const passwordOk = await verifyPassword(
    password,
    user && user.status === 'active' && user.password_hash ? user.password_hash : DUMMY_PASSWORD_HASH,
  );
  const ok = Boolean(user && user.status === 'active' && user.password_hash && passwordOk);
  // Шаг 2: при неудаче — аудит 'login_failed' перед прежним 401 (текст/код те же).
  if (!user || !ok) {
    await recordAuthEvent('login_failed', { login, ip, accountId: acc, userAgent });
    return res.status(401).json({ error: t('Неверный логин или пароль') });
  }

  // Шаг 3: пароль верный, но IP не в allowlist аккаунта → 'ip_blocked' + 403.
  // При пустом allowlist isIpAllowed=true (вход с любого IP — поток не меняется).
  if (!(await isIpAllowed(acc, ip))) {
    await recordAuthEvent('ip_blocked', { login, ip, accountId: acc, userAgent });
    return res.status(403).json({ error: t('Вход с этого IP запрещён') });
  }

  const factor = await finishPasswordLogin({
    accountId: acc, userId: user.id, verifiedHash: user.password_hash, password,
    code: typeof req.body?.code === 'string' ? req.body.code.trim().slice(0, 64) : '',
    ip, userAgent,
  });
  if (factor.kind === 'required') return res.json({ requiresTwoFactor: true });
  if (factor.kind !== 'success') {
    await recordAuthEvent('login_failed', { login: user.login, ip, accountId: acc, userAgent, details: { secondFactor: true } });
    return res.status(factor.kind === 'locked' ? 429 : 401).json({ error: factor.kind === 'locked'
      ? t('Слишком много неверных кодов, попробуйте через 15 минут') : t('Неверный или уже использованный код') });
  }

  // Ре-хеш при входе: если хеш пароля сделан по устаревшему (меньшему) cost-параметру N,
  // прозрачно пере-хешируем текущим N и обновляем users.password_hash. Best-effort —
  // сбой обновления НЕ должен ломать успешный вход. Скоуп по id + account_id через
  // bypassQuery (аккаунт-контекст на этом публичном роуте ещё не установлен, как и при
  // чтении пользователя выше). Пароль гарантированно верен: сюда доходим только после ok.
  if (needsRehash(user.password_hash)) {
    try {
      const newHash = await hashPassword(password);
      await bypassQuery(
        'UPDATE users SET password_hash = $1 WHERE id = $2 AND account_id = $3 AND password_hash = $4',
        [newHash, user.id, acc, user.password_hash]
      );
    } catch (e) {
      lg.warn({ err: e, userId: user.id }, 'password rehash on login failed (non-fatal)');
    }
  }

  // Шаг 4: полный успех — аудит и выдача сессии как раньше.
  const token = factor.token;
  await recordAuthEvent('login_success', { login: user.login, ip, accountId: acc, userAgent, details: { userId: user.id } });
  // Разделы отдаём сразу: меню обязано прятать то, что сервер всё равно
  // закроет, иначе человек упирается в 403 из пустого места.
  const userLocale = normalizeLocale(user.locale);
  const effectiveLocale = userLocale ?? normalizeLocale(req.get(CLIENT_LOCALE_HEADER)) ?? requestLocale();
  const serverDefaultLocale = defaultServerLocale();
  res.json({
    token,
    defaultLocale: serverDefaultLocale,
    defaultCurrency: defaultServerCurrency(serverDefaultLocale),
    user: {
      id: user.id, accountId: user.account_id, login: user.login, name: user.name.trim(), role: user.role,
      isStaff: user.is_staff !== false,
      avatarUrl: avatarMetadata(user.id, user.avatar_hash, user.avatar_version).avatarUrl,
      avatarVersion: Number(user.avatar_version ?? 0),
      avatarDisplaySize: user.avatar_display_size ?? 'normal',
      permissionRoleId: user.permission_role_id != null ? Number(user.permission_role_id) : null,
      permissionRoleKey: user.permission_role_key ?? null,
      permissionRoleName: user.permission_role_name
        ? localizePermissionRoleName(user.permission_role_key, user.permission_role_name, effectiveLocale)
        : null,
      locale: userLocale,
      sections: await sectionsOfUserAtLogin(user.id),
      canFinance: canSeeFinance({
        accountId: user.account_id, userId: user.id, role: user.role, login: user.login, isStaff: user.is_staff === true,
      }),
    },
  });
}));

// Личная настройка доступна каждому человеку; userId только из сессии.
const factorInput = z.object({ password: z.string().min(1).max(200), code: z.string().trim().min(1).max(64) });
authRouter.get('/auth/two-factor', requireAuth, wrap(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(await twoFactorStatus(req.auth!));
}));
authRouter.post('/auth/two-factor/setup', requireAuth, passwordLimiter, wrap(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const { password } = factorInput.pick({ password: true }).parse(req.body);
  res.json(await beginTwoFactor(req.auth!, password));
}));
authRouter.post('/auth/two-factor/confirm', requireAuth, passwordLimiter, wrap(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const { password, code } = factorInput.parse(req.body);
  const result = await confirmTwoFactor(req.auth!, password, code);
  await recordAuthEvent('two_factor_enabled', { login: req.auth!.login, accountId: req.auth!.accountId, ip: clientIp(req), userAgent: req.headers['user-agent'] ?? null });
  res.json(result);
}));
authRouter.post('/auth/two-factor/disable', requireAuth, passwordLimiter, wrap(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const { password, code } = factorInput.parse(req.body);
  await disableTwoFactor(req.auth!, password, code);
  await recordAuthEvent('two_factor_disabled', { login: req.auth!.login, accountId: req.auth!.accountId, ip: clientIp(req), userAgent: req.headers['user-agent'] ?? null });
  res.json({ ok: true });
}));

/** POST /api/auth/signup-request — заявка на регистрацию (публичный роут).
 *  Открытый signup закрыт по решению владельца: доступ выдаёт администратор,
 *  одобряя заявку и назначая роль. Никакого авто-логина — только «заявка принята». */
const signupRequestSchema = z.object({
  login: z.string().trim().min(2).max(120),
  password: z.string().min(PASSWORD_MIN_LEN).max(256),
  name: z.string().trim().min(1).max(120),
  surname: z.string().trim().max(120).nullish(),
  email: z.string().trim().max(254).nullish(),
  comment: z.string().trim().max(1000).nullish(),
});

authRouter.post('/auth/signup-request', signupLimiter, wrap(async (req, res) => {
  const input = signupRequestSchema.parse(req.body ?? {});
  await createSignupRequest({
    login: input.login,
    password: input.password,
    name: input.name,
    surname: input.surname || undefined,
    email: input.email || undefined,
    comment: input.comment || undefined,
  });
  res.status(201).json({ ok: true });
}));

/** POST /api/auth/logout — завершить текущую сессию. */
authRouter.post('/auth/logout', wrap(async (req, res) => {
  const header = req.headers.authorization;
  const m = typeof header === 'string' ? /^Bearer\s+(.+)$/i.exec(header.trim()) : null;
  if (m) await deleteSession(m[1]!.trim());
  // Аудит выхода (best-effort): req.auth заполняется attachSession до роута.
  await recordAuthEvent('logout', {
    login: req.auth?.login ?? '',
    details: req.auth ? { userId: req.auth.userId } : {},
    ip: clientIp(req),
    accountId: req.auth?.accountId ?? null,
    userAgent: req.headers['user-agent'] ?? null,
  });
  res.json({ ok: true });
}));

/**
 * POST /api/auth/password — смена своего пароля.
 *
 * Текущий пароль обязателен: сессию могли оставить открытой на чужом
 * компьютере, и без него смена пароля стала бы способом угнать учётку.
 *
 * Остальные сессии завершаются, если человек не снял галочку «Завершить
 * другие сессии» (по умолчанию она стоит): пароль меняют чаще всего потому,
 * что он мог утечь, и старые входы с ним должны закрыться. Текущая сессия
 * остаётся. Чтобы оставить остальные сессии, клиент передаёт revokeOthers: false.
 */
const passwordChangeSchema = z.object({
  current: z.string().min(1).max(MAX_PASSWORD_LENGTH),
  next: z.string().min(PASSWORD_MIN_LEN).max(200),
  revokeOthers: z.boolean().optional(),
});

authRouter.post('/auth/password', requireAuth, passwordLimiter, wrap(async (req, res) => {
  const { current, next, revokeOthers } = passwordChangeSchema.parse(req.body ?? {});
  const userId = req.auth!.userId;

  const row = (await bypassQuery(
    'SELECT password_hash FROM users WHERE id = $1', [userId]
  )).rows[0] as { password_hash: string | null } | undefined;
  if (!row || !(await verifyPassword(current, row.password_hash))) {
    await recordAuthEvent('password_change_failed', {
      login: req.auth!.login,
      ip: clientIp(req),
      accountId: req.auth!.accountId,
      userAgent: req.headers['user-agent'] ?? null,
    });
    res.status(400).json({ error: t('Текущий пароль неверен') });
    return;
  }
  if (current === next) {
    res.status(400).json({ error: t('Новый пароль совпадает с текущим') });
    return;
  }

  await bypassQuery('UPDATE users SET password_hash = $2 WHERE id = $1', [userId, await hashPassword(next)]);
  const revokedSessions = revokeOthers !== false
    ? (await revokeOtherSessions(req.auth!, requestMeta(req))).revoked
    : 0;
  await recordAuthEvent('password_changed', {
    login: req.auth!.login,
    ip: clientIp(req),
    accountId: req.auth!.accountId,
    userAgent: req.headers['user-agent'] ?? null,
    details: { userId, revokedSessions },
  });
  lg.info({ userId, revokedSessions }, 'пароль изменён владельцем учётной записи');
  res.json({ ok: true, revokedSessions });
}));

/** Откуда запрос — для журнала входов. */
function requestMeta(req: Request): RequestMeta {
  return { ip: clientIp(req), userAgent: req.headers['user-agent'] ?? null };
}

/*
 * «Активные сессии» (жучок №233): свои входы и их завершение. Только свои —
 * user_id в каждом запросе берётся из сессии, а не из адреса.
 */
const sessionsLimiter = makeLimiter(15 * 60_000, 60);
const sessionIdSchema = z.coerce.number().int().positive().safe();

/** GET /api/auth/sessions — свои действующие сессии, текущая первой. */
authRouter.get('/auth/sessions', requireAuth, wrap(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(await listOwnSessions(req.auth!));
}));

/** DELETE /api/auth/sessions/:id — завершить свою сессию на другом устройстве. */
authRouter.delete('/auth/sessions/:id', requireAuth, sessionsLimiter, wrap(async (req, res) => {
  const id = sessionIdSchema.parse(req.params.id);
  res.json(await revokeOwnSession(req.auth!, id, requestMeta(req)));
}));

/** POST /api/auth/sessions/revoke-others — выйти на всех других устройствах. */
authRouter.post('/auth/sessions/revoke-others', requireAuth, sessionsLimiter, wrap(async (req, res) => {
  res.json(await revokeOtherSessions(req.auth!, requestMeta(req)));
}));

// Этот роутер стоит до общего tenant-middleware: собственный профиль получает
// контекст аккаунта явно, а не через значения из тела запроса.
authRouter.get('/auth/profile', requireAuth, wrap(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(await runWithAccount(req.auth!.accountId, () => getOwnProfile(req.auth!)));
}));
authRouter.patch('/auth/profile', requireAuth, profileLimiter, wrap(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const patch = ownProfilePatchSchema.parse(req.body ?? {});
  res.json(await runWithAccount(req.auth!.accountId, () => patchOwnProfile(req.auth!, patch, undefined, undefined, requestMeta(req))));
}));

/** GET /api/auth/me — текущий пользователь (требует сессию). */
authRouter.get('/auth/me', requireAuth, wrap(async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const edition = getEditionPlugin().getContext();
  // Разделы отдаём вместе с пользователем: меню обязано прятать то, что
  // сервер всё равно закроет, иначе человек упирается в 403 из пустого места.
  const locale = requestLocale();
  res.json({
    id: req.auth!.userId,
    accountId: req.auth!.accountId,
    login: req.auth!.login,
    name: req.auth!.name,
    role: req.auth!.role,
    // Сотрудник или внешняя учётка (клиент с кабинетом): от этого зависит, что
    // показывать, — например, ответ клиенту от имени бота поддержки.
    isStaff: req.auth!.isStaff,
    avatarUrl: req.auth!.avatarUrl ?? null,
    avatarVersion: req.auth!.avatarVersion ?? 0,
    avatarDisplaySize: req.auth!.avatarDisplaySize ?? 'normal',
    permissionRoleId: req.auth!.permissionRoleId ?? null,
    permissionRoleKey: req.auth!.permissionRoleKey ?? null,
    permissionRoleName: req.auth!.permissionRoleName
      ? localizePermissionRoleName(req.auth!.permissionRoleKey, req.auth!.permissionRoleName, locale)
      : null,
    locale: req.auth!.locale ?? null,
    defaultLocale: defaultServerLocale(),
    defaultCurrency: defaultServerCurrency(),
    sections: await runWithAccount(req.auth!.accountId, () => sectionsOfUser(req.auth!.userId)),
    canFinance: hasCapability(edition, 'finance.onec') && canSeeFinance(req.auth),
    edition,
    /*
     * Домен виртуальных ящиков записей — с сервера, а не из константы во фронте.
     *
     * Карточка предлагала копировать адрес на inbox.avateam.app: это значение
     * по умолчанию из кода, почта на него никуда не доходит. Домен не настроен —
     * фронт просто не показывает адрес, вместо того чтобы выдавать нерабочий.
     */
    inboxDomain: (process.env.INBOX_DOMAIN || '').trim() || null,
  });
}));
