import { ref } from 'vue';
import { api } from './api';
import { browserTimeZone } from './browser-timezone';
import { rememberUserAvatar, resetUserAvatars } from './profile/user-avatar-state';
import type { AvatarProfile } from './profile/user-avatar-state';
import type { OwnProfile } from './profile/user-profile-api';
import { setEditionContext, resetEditionContext } from './edition';
import { applyServerLocaleConfig, getLocaleMutationSeq, localeHeader } from './i18n';
import { clearRecent, purgeOtherRecentScopes, setRecentScope, type RecentScope } from './recent';
import type { AvatarDisplaySize, EditionContext, Locale } from '@avateam/shared';
import { t as tr } from '@/i18n';

// Хранилище сессии на клиенте: токен в localStorage + реактивное состояние.
// Компромисс Ф0: Bearer-токен в localStorage (просто при отдельном API-origin).
// XSS-устойчивее были бы httpOnly-cookie — отметка для будущего ужесточения.

const TOKEN_KEY = 'avateam.token';
const USER_KEY = 'avateam.user';

export type Role = 'owner' | 'admin' | 'member';

export interface AuthUser {
  id: number;
  /** Идентификатор аккаунта (тенанта), если сервер передаёт его в профиле сессии. */
  accountId?: number;
  login: string;
  name: string;
  role: Role;
  /**
   * Разделы, открытые пользователю; null — все. Сервер закрывает их сам
   * (403 на маршрутах раздела) — здесь это нужно, чтобы не показывать пункт
   * меню, за которым человека всё равно ждёт отказ.
   */
  sections?: string[] | null;
  /** Только свежее решение сервера при входе или чтении /auth/me. */
  canFinance?: boolean;
  /** Активная редакция и доступные модули (приходит с сервера в /auth/me). */
  edition?: EditionContext;
  /** Назначенная настраиваемая роль прав доступа (null — базовые права). */
  permissionRoleId?: number | null;
  permissionRoleKey?: string | null;
  permissionRoleName?: string | null;
  /**
   * Домен виртуальных ящиков записей. null — приём почты на записи не настроен,
   * и адрес в карточке не показывается: раньше там стоял домен по умолчанию из
   * кода, письма на который никуда не доходили.
   */
  inboxDomain?: string | null;
  /** Сотрудник компании; false — внешняя учётка (клиент с кабинетом). */
  isStaff?: boolean;
  avatarUrl?: string | null;
  avatarVersion?: number;
  avatarDisplaySize?: AvatarDisplaySize;
  /** Личный язык интерфейса пользователя (null — язык по умолчанию). */
  locale?: Locale | null;
}

type AuthMeResponse = AuthUser & {
  defaultLocale?: Locale | null;
  defaultCurrency?: string | null;
};

function withoutFinance(user: AuthUser): AuthUser {
  const copy = { ...user };
  delete copy.canFinance;
  delete copy.edition;
  return copy;
}

function saveUser(user: AuthUser): void {
  localStorage.setItem(USER_KEY, JSON.stringify(withoutFinance(user)));
}

function parseStoredUser(raw: string | null): AuthUser | null {
  if (!raw) return null;
  try {
    const user = JSON.parse(raw) as AuthUser | null;
    if (!user || typeof user !== 'object' || typeof user.id !== 'number') return null;
    // В старых версиях решение сервера сохранялось вместе с профилем.
    return withoutFinance(user);
  } catch {
    return null;
  }
}

function readUser(): AuthUser | null {
  try {
    return parseStoredUser(localStorage.getItem(USER_KEY));
  } catch {
    return null;
  }
}

function readToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export const token = ref<string | null>(readToken());
export const currentUser = ref<AuthUser | null>(readUser());
let profileRevision = 0;

function rememberOwnAvatar(user: AuthUser): void {
  rememberUserAvatar({ userId: user.id, avatarUrl: user.avatarUrl ?? null, avatarVersion: user.avatarVersion ?? 0 });
}
function recentScopeOf(user: AuthUser): RecentScope {
  return { accountId: user.accountId ?? null, userId: user.id };
}
function sameRecentOwner(a: AuthUser | null, b: AuthUser | null): boolean {
  return !!a && !!b && a.id === b.id && (a.accountId ?? null) === (b.accountId ?? null);
}
if (currentUser.value) rememberOwnAvatar(currentUser.value);
if (token.value && currentUser.value) setRecentScope(recentScopeOf(currentUser.value));
else clearRecent();

function syncAuthFromStorage(event: StorageEvent): void {
  if (event.storageArea && event.storageArea !== localStorage) return;
  if (event.key !== null && event.key !== TOKEN_KEY && event.key !== USER_KEY) return;

  const previousUser = currentUser.value;
  const previousToken = token.value;
  const nextToken = event.key === null ? null : event.key === TOKEN_KEY ? event.newValue : readToken();
  const nextUser = event.key === null ? null : event.key === USER_KEY ? parseStoredUser(event.newValue) : readUser();

  if (!nextToken || !nextUser) {
    profileRevision++;
    resetUserAvatars();
    resetEditionContext();
    clearRecent(previousUser ? recentScopeOf(previousUser) : null, { purgeAll: false });
    token.value = null;
    currentUser.value = null;
    return;
  }

  const nextScope = recentScopeOf(nextUser);
  const sameOwner = sameRecentOwner(previousUser, nextUser);
  const sameSession = sameOwner && previousToken === nextToken;
  if (!sameOwner) {
    profileRevision++;
    resetUserAvatars();
    resetEditionContext();
    clearRecent(previousUser ? recentScopeOf(previousUser) : null, { purgeAll: false, keepScope: nextScope });
    token.value = nextToken;
    currentUser.value = nextUser;
    rememberOwnAvatar(nextUser);
    setRecentScope(nextScope);
    return;
  }

  token.value = nextToken;
  currentUser.value = sameSession && previousUser
    ? {
        ...nextUser,
        ...(previousUser.canFinance !== undefined ? { canFinance: previousUser.canFinance } : {}),
        ...(previousUser.edition !== undefined ? { edition: previousUser.edition } : {}),
      }
    : nextUser;
  if (!sameSession) {
    profileRevision++;
    resetEditionContext();
  }
  rememberOwnAvatar(currentUser.value);
  setRecentScope(nextScope);
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', syncAuthFromStorage);
}

/** Фото меняется отдельно от полей карточки и сразу обновляет меню пользователя. */
export function applyAvatarChange(profile: AvatarProfile): void {
  rememberUserAvatar(profile);
  const user = currentUser.value;
  if (!user || user.id !== profile.userId || (user.avatarVersion ?? 0) > profile.avatarVersion) return;
  currentUser.value = { ...user, avatarUrl: profile.avatarUrl, avatarVersion: profile.avatarVersion };
  saveUser(currentUser.value);
}

/** Ответ сохранения относится к той сессии, из которой отправили форму. */
export function applyOwnProfileChange(profile: OwnProfile, sessionToken: string): boolean {
  const user = currentUser.value;
  if (!user || user.id !== profile.id || token.value !== sessionToken) return false;
  profileRevision++;
  // Имя, фото и личный размер аватаров не затрагивают роль и доступы.
  currentUser.value = {
    ...user,
    name: [profile.name, profile.surname].map((part) => part.trim()).filter(Boolean).join(' '),
    avatarDisplaySize: profile.avatarDisplaySize,
    ...(profile.locale !== undefined ? { locale: profile.locale } : {}),
  };
  applyAvatarChange({ userId: profile.id, avatarUrl: profile.avatarUrl, avatarVersion: profile.avatarVersion });
  saveUser(currentUser.value);
  return true;
}

/**
 * Заголовки сессии для fetch (пустой объект, если не залогинен): авторизация и
 * пояс браузера. По поясу сервер считает «сегодня» и даты без времени, когда у
 * человека нет личного пояса, а организация на умолчании UTC, — как интерфейс
 * (жучки №204, №206, №210: срок «завтра 08:59», сроки ассистента на день раньше,
 * CSV по UTC).
 */
export function authHeader(): Record<string, string> {
  if (!token.value) return { ...localeHeader() };
  const zone = browserTimeZone();
  return {
    Authorization: `Bearer ${token.value}`,
    ...(zone ? { 'X-Time-Zone': zone } : {}),
    ...localeHeader(),
  };
}

function setSession(t: string, user: AuthUser): void {
  const previousUser = currentUser.value;
  const nextScope = recentScopeOf(user);
  profileRevision++;
  resetUserAvatars();
  if (previousUser && !sameRecentOwner(previousUser, user)) {
    clearRecent(recentScopeOf(previousUser), { purgeAll: true, keepScope: nextScope });
  } else {
    purgeOtherRecentScopes(nextScope);
  }
  token.value = t;
  currentUser.value = user;
  saveUser(user);
  localStorage.setItem(TOKEN_KEY, t);
  rememberOwnAvatar(user);
  setRecentScope(nextScope);
  if (user.edition) setEditionContext(user.edition);
}

/** Сбросить локальную сессию (logout/401). Не ходит на сервер. */
export function clearAuth(): void {
  const previousUser = currentUser.value;
  profileRevision++;
  resetUserAvatars();
  resetEditionContext();
  clearRecent(previousUser ? recentScopeOf(previousUser) : null);
  token.value = null;
  currentUser.value = null;
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
}

/** Войти: { token, user }. Бросает Error с текстом сервера при неудаче. */
export async function login(loginName: string, password: string, code?: string): Promise<boolean> {
  const res = await fetch('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...localeHeader() },
    body: JSON.stringify({ login: loginName, password, ...(code ? { code } : {}) })
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    requiresTwoFactor?: boolean;
    token: string;
    user: AuthMeResponse;
    defaultLocale?: Locale | null;
    defaultCurrency?: string | null;
  };
  if (data.requiresTwoFactor) return false;
  if (!data.token || !data.user) throw new Error(tr('Не удалось подтвердить вход'));
  const { defaultLocale: userDefaultLocale, defaultCurrency: userDefaultCurrency, ...cleanUser } = data.user;
  const effectiveDefaultLocale = data.defaultLocale ?? userDefaultLocale;
  const effectiveDefaultCurrency = data.defaultCurrency ?? userDefaultCurrency;
  await applyServerLocaleConfig({
    ...(cleanUser.locale !== undefined ? { userLocale: cleanUser.locale } : {}),
    ...(effectiveDefaultLocale !== undefined ? { defaultLocale: effectiveDefaultLocale } : {}),
    ...(effectiveDefaultCurrency !== undefined ? { defaultCurrency: effectiveDefaultCurrency } : {}),
  });
  setSession(data.token, cleanUser);
  if (cleanUser.canFinance === undefined) void refreshMe();
  return true;
}

/** Подать заявку на регистрацию. Открытый signup закрыт: доступ выдаёт
 *  администратор, одобряя заявку. Сессии здесь НЕ возникает — только «принято». */
export async function submitSignupRequest(input: {
  login: string;
  password: string;
  name: string;
  surname?: string;
  email?: string;
  comment?: string;
}): Promise<void> {
  await api.signupRequest(input);
}

/**
 * Перечитать текущего пользователя с сервера. Нужно на старте приложения:
 * состав разделов мог поменяться, пока вкладка была закрыта, а сохранённая
 * копия в localStorage об этом не знает.
 * Ошибку глотаем: работать с прежней копией лучше, чем не пустить в приложение.
 */
export async function refreshMe(): Promise<void> {
  if (!token.value) return;
  const requestedToken = token.value;
  const requestedProfileRevision = profileRevision;
  const requestedLocaleSeq = getLocaleMutationSeq();
  try {
    const res = await fetch('/api/auth/me', { headers: { ...authHeader(), ...localeHeader() }, cache: 'no-store' });
    if (!res.ok) throw new Error(tr('Не удалось подтвердить доступ'));
    const me = (await res.json()) as AuthMeResponse;
    if (token.value !== requestedToken) return;
    const { defaultLocale, defaultCurrency, ...userRest } = me;
    let user: AuthUser = userRest;
    const current = currentUser.value;
    // Перечитка, начатая до сохранения формы, не возвращает прежнее имя.
    if (current?.id === user.id && requestedProfileRevision !== profileRevision) {
      user = {
        ...user,
        name: current.name,
        avatarDisplaySize: current.avatarDisplaySize,
        ...(current.locale !== undefined ? { locale: current.locale } : {}),
      };
    }
    if (current?.id === user.id && (current.avatarVersion ?? 0) > (user.avatarVersion ?? 0)) {
      user = { ...user, avatarUrl: current.avatarUrl, avatarVersion: current.avatarVersion };
    }
    currentUser.value = user;
    saveUser(user);
    rememberOwnAvatar(user);
    const nextScope = recentScopeOf(user);
    if (current && !sameRecentOwner(current, user)) {
      clearRecent(recentScopeOf(current), { purgeAll: true, keepScope: nextScope });
    }
    setRecentScope(nextScope);
    if (user.edition) setEditionContext(user.edition);
    await applyServerLocaleConfig({
      ...(user.locale !== undefined ? { userLocale: user.locale } : {}),
      ...(defaultLocale !== undefined ? { defaultLocale } : {}),
      ...(defaultCurrency !== undefined ? { defaultCurrency } : {}),
      ifLocaleSeqUnchanged: requestedLocaleSeq,
    });
  } catch {
    if (token.value === requestedToken && currentUser.value?.canFinance) {
      currentUser.value = withoutFinance(currentUser.value);
    }
  }
}

/** Выйти: завершить сессию на сервере (best-effort) и очистить локально. */
export async function logout(): Promise<void> {
  try {
    await fetch('/api/auth/logout', { method: 'POST', headers: { ...authHeader(), ...localeHeader() } });
  } catch {
    /* всё равно очищаем локально */
  }
  clearAuth();
}

/**
 * Открыт ли раздел текущему пользователю.
 *
 * Панели «Обзора» спрашивают об этом ДО запроса. Раньше они звали чужой раздел,
 * получали 403 и красиво объясняли неудачу — но 403 успевал попасть в консоль,
 * а запрос уходил впустую. Закрытый раздел — не ошибка, а известный заранее факт.
 *
 * Пустой список разделов у пользователя означает «открыты все»: так заведено в
 * учётках, которым разделы никто не ограничивал.
 */
export function sectionOpen(key: string): boolean {
  if (key === 'finance' && (!token.value || currentUser.value?.canFinance !== true)) return false;
  const allowed = currentUser.value?.sections;
  return !Array.isArray(allowed) || allowed.includes(key);
}
