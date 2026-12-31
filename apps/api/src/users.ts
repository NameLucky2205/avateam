// Администрирование пользователей аккаунта (только owner/admin — роуты под
// requireRole в admin.ts). Создание пользователя СРАЗУ заводит почтовый ящик.
//
// Безопасность:
//   - пароль хешируется тем же hashPassword, что проверяет логин (auth/password.ts),
//     формат scrypt$N$r$p$salt$hash — совместимость с verifyPassword гарантирована;
//   - весь SQL параметризован;
//   - все операции скоупятся accountId (изоляция аккаунта);
//   - защита последнего owner: нельзя понизить/удалить единственного владельца.

import { pool, tx, type Db } from './db.js';
import { assertLoginIdentitiesFree } from './user-profile.js';
import { avatarColumnsSql } from './user-avatar-meta.js';
import { auditPermissionChange } from './permission-context.js';
import { changedSettingKeys } from './account-settings-audit.js';
import { accountId } from './metamodel.js';
import { claimMailbox } from './email/mailbox-claim.js';
import { recordAuthEvent } from './security/login-guard.js';
import { hashPassword } from './auth/password.js';
import { normalizeMailboxAddress } from './mailbox-address.js';
import { distinctSurname, personDisplayName } from './user-name.js';
import { normalizeSections, SECTIONS, t } from '@avateam/shared';

// ─── Контракт (camelCase в JSON; совпадает с фронтом) ─────────────────────────

export type UserRole = 'owner' | 'admin' | 'member';

/**
 * Тип учётной записи — ось «свой/чужой», отдельная от роли.
 *
 * staff  — сотрудник компании;
 * client — внешний пользователь (клиент, контакт) с личным кабинетом: не видит
 *          внутренние комментарии и не может получить права администратора.
 *
 * Почему не четвёртая роль: роль — это объём прав ВНУТРИ компании, и код
 * трактует «не member» как «привилегированный». Клиент с такой ролью получил бы
 * больше рядового сотрудника. Подробнее — миграция 0067.
 */
export type UserKind = 'staff' | 'client' | 'agent';

const VALID_KINDS: readonly UserKind[] = ['staff', 'client', 'agent'] as const;

function normalizeKind(kind: UserKind | undefined): UserKind {
  return kind != null && VALID_KINDS.includes(kind) ? kind : 'staff';
}

/**
 * Клиенту доступна единственная роль — member. То же самое запрещает CHECK в
 * базе; здесь проверяем заранее, чтобы вернуть понятную 400-ю вместо 500-й на
 * нарушении ограничения.
 */
function assertKindRole(kind: UserKind, role: UserRole): void {
  // Агента ограничение не касается: его права — решение того, кто его завёл.
  if (kind === 'client' && role !== 'member') {
    throw httpError(400, 'Клиент не может быть владельцем или администратором');
  }
}

export interface AdminUser {
  id: number;
  login: string;
  name: string;
  surname: string;
  email: string | null;
  role: UserRole;
  kind: UserKind;
  /** Производное от kind (колонка GENERATED): сотрудник видит внутренние комментарии. */
  isStaff: boolean;
  status: string;
  mailbox: string | null; // адрес почтового ящика (email_mailboxes) или null
  avatarUrl?: string | null;
  avatarVersion?: number;
  phone?: string;
  jobTitle?: string;
  department?: string;
  /** NULL — все разделы (текущие и будущие); массив ключей — только эти. */
  sections: string[] | null;
  /** Свободное описание: чем занят человек, что поручают агенту. */
  description: string;
  /** Настройки агента; у человека все три пусты (ограничение в базе). */
  agent: AgentProfile;
}

/** Настройки программного исполнителя. Пустые значения = не заполнено. */
export interface AgentProfile {
  /** Человек, отвечающий за действия агента. */
  ownerId: number | null;
  ownerName: string | null;
  /** Где физически живёт: машина или сервер. */
  host: string;
  /** Среда и модель, например «Claude Code, Opus». */
  model: string;
}

export interface CreateUserInput {
  login: string;
  password: string;
  name: string;
  surname?: string;
  email?: string;
  role?: UserRole;
  kind?: UserKind;
  createMailbox?: boolean;
  mailboxAddress?: string;
  teamId?: number;
  /** null/не задано — все разделы; массив ключей — только эти. */
  sections?: string[] | null;
  description?: string;
  phone?: string;
  jobTitle?: string;
  department?: string;
  /** Настройки агента; принимаются только при kind='agent'. */
  agent?: AgentProfileInput;
}

/** Настройки агента во входных данных: любое поле можно не передавать. */
export interface AgentProfileInput {
  ownerId?: number | null;
  host?: string;
  model?: string;
}

export interface UpdateUserPatch {
  name?: string;
  surname?: string;
  email?: string | null;   // null/'' очищает email
  role?: UserRole;
  kind?: UserKind;
  status?: string;
  /** null — все разделы; массив ключей — только эти (см. @avateam/shared SECTIONS). */
  sections?: string[] | null;
  password?: string;
  description?: string;
  phone?: string;
  jobTitle?: string;
  department?: string;
  agent?: AgentProfileInput;
  /** null — снять ограничения; массив — разрешить только эти разделы. */
}

/** Запись почтового ящика для вкладки «Почтовые ящики». */
export interface AdminMailbox {
  id: number;
  userId: number;
  userName: string;
  email: string;
  displayName: string | null;
}

// ─── Константы ────────────────────────────────────────────────────────────────

const MAIL_DOMAIN = '@avateam.ru';
export const PASSWORD_MIN_LEN = 10;
export const PASSWORD_MAX_LEN = 256;
const LOCAL_PART_RE = /^[a-zA-Z0-9._-]+$/;
const VALID_ROLES: readonly UserRole[] = ['owner', 'admin', 'member'];

// ─── Утилиты ──────────────────────────────────────────────────────────────────

/** Бросить HTTP-ошибку с кодом статуса (обрабатывается error middleware в server.ts). */
function httpError(status: number, message: string): Error {
  return Object.assign(new Error(message), { status });
}

function normalizeEmail(raw: string | null | undefined): string | null {
  const trimmed = (raw ?? '').trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
}

function maskEmail(email: string | null): string | null {
  if (!email) return null;
  const at = email.indexOf('@');
  if (at <= 0) return '***';
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  const visible = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
  return `${visible}***@${domain}`;
}

function uniqueViolationConstraint(err: unknown): string | null {
  if (!err || typeof err !== 'object') return null;
  const e = err as { code?: unknown; constraint?: unknown };
  if (e.code !== '23505') return null;
  return typeof e.constraint === 'string' ? e.constraint : '';
}

function profileText(value: string | undefined, maximum: number, label: string): string {
  const text = (value ?? '').trim();
  if (text.length > maximum) throw httpError(400, t('{v0}: не больше {v1} символов', { v0: label, v1: maximum }));
  return text;
}

/** Локальная часть адреса по логину: латиница/цифры/._- иначе user{id}. */
function localPart(login: string, userId: number): string {
  return LOCAL_PART_RE.test(login) ? login : `user${userId}`;
}

/** Отображаемое имя ящика: «name surname», без повтора одинаковых частей; пустое → null. */
function displayNameOf(name: string, surname: string): string | null {
  return personDisplayName(name, surname);
}

/**
 * Адрес ящика, введённый человеком, — проверенный, или null, если не введён.
 *
 * Форма подставляла «логин@avateam.ru», и у логина-почты выходил адрес с двумя
 * «@» — «user@mail.example.com@avateam.ru» (жучок №234). Сервер принимал
 * его как есть: проверка адреса стояла только у переименования ящика.
 */
function explicitMailboxAddress(raw: string | undefined): string | null {
  if (!raw || raw.trim().length === 0) return null;
  const normalized = normalizeMailboxAddress(raw);
  if (!normalized.ok) throw httpError(400, normalized.error);
  return normalized.address;
}

/** Нормализовать роль из ввода: только из допустимого набора, иначе дефолт member. */
function normalizeRole(role: UserRole | undefined): UserRole {
  return role != null && VALID_ROLES.includes(role) ? role : 'member';
}

/**
 * Роль владельца раздаёт и снимает только владелец.
 *
 * Админка открыта администраторам, а PATCH /admin/users/:id принимал любую роль —
 * то есть администратор выдавал владельца сам себе, получал финансы и мог
 * понизить настоящего владельца. Проверено на боевом: обе операции проходили.
 * Поэтому решение — не «кому можно в админку», а «кто вправе трогать owner».
 */
export function assertMayChangeRole(actorRole: UserRole, currentRole: UserRole, nextRole: UserRole): void {
  if (actorRole === 'owner' || currentRole === nextRole) return;
  if (nextRole === 'owner') throw httpError(403, 'Назначить владельца может только владелец');
  if (currentRole === 'owner') throw httpError(403, 'Снять роль владельца может только владелец');
}

/**
 * Учётную запись владельца вправе трогать только владелец.
 *
 * Роль — не единственный путь наверх: сброс пароля владельца и его удаление
 * дают ровно то же самое (зашёл под новым паролем — ты владелец). Поэтому
 * проверка одна на все три операции и стоит в маршрутах, где известен актор.
 */
export async function assertMayManageUser(actorRole: UserRole, targetId: number, db: Db = pool): Promise<void> {
  if (actorRole === 'owner') return;
  const acc = await accountId();
  const row = (await db.query(
    'SELECT role FROM users WHERE account_id = $1 AND id = $2', [acc, targetId]
  )).rows[0] as { role: UserRole } | undefined;
  if (!row) throw httpError(404, 'Пользователь не найден');
  if (row.role === 'owner') {
    throw httpError(403, 'Учётную запись владельца может менять только владелец');
  }
}

/** Заводить владельца вправе только владелец (иначе админ создаёт себе второй аккаунт-владельца). */
export function assertMayCreateWithRole(actorRole: UserRole, nextRole: UserRole | undefined): void {
  if (normalizeRole(nextRole) === 'owner' && actorRole !== 'owner') {
    throw httpError(403, 'Создать владельца может только владелец');
  }
}

// Сырая строка пользователя из БД (с LEFT JOIN на email_mailboxes для mailbox).
interface UserRow {
  id: number;
  login: string;
  name: string;
  surname: string;
  email: string | null;
  role: UserRole;
  kind: UserKind;
  isStaff: boolean;
  status: string;
  mailbox: string | null;
  sections: string[] | null;
  description: string | null;
  agentOwnerId: number | null;
  agentOwnerName: string | null;
  agentHost: string | null;
  agentModel: string | null;
  avatarUrl?: string | null;
  avatarVersion?: number;
  phone?: string;
  jobTitle?: string;
  department?: string;
}

// SELECT с LEFT JOIN на ящик: берём минимальный email_address по account+user.
// (По логике приложения ящик один на пользователя; берём детерминированно MIN.)
const USER_SELECT = `
  SELECT u.id, u.login, u.name, u.surname, u.email, u.role, u.kind,
         u.is_staff AS "isStaff", u.status, u.sections, ${avatarColumnsSql('u')},u.phone,u.job_title AS "jobTitle",u.department,
         u.description, u.agent_owner_id AS "agentOwnerId",
         u.agent_host AS "agentHost", u.agent_model AS "agentModel",
         (SELECT btrim(o.name || ' ' || o.surname)
            FROM users o WHERE o.id = u.agent_owner_id) AS "agentOwnerName",
         (SELECT em.email_address
            FROM email_mailboxes em
           WHERE em.account_id = u.account_id AND em.user_id = u.id
           ORDER BY em.id LIMIT 1) AS mailbox
    FROM users u`;

function toAdminUser(row: UserRow): AdminUser {
  return {
    id: Number(row.id),
    login: row.login,
    name: row.name,
    surname: row.surname,
    email: row.email,
    role: row.role,
    kind: row.kind,
    isStaff: row.isStaff !== false,
    status: row.status,
    mailbox: row.mailbox,
    avatarUrl: row.avatarUrl ?? null,
    avatarVersion: Number(row.avatarVersion ?? 0),
    phone: row.phone ?? '',
    jobTitle: row.jobTitle ?? '',
    department: row.department ?? '',
    sections: Array.isArray(row.sections) ? row.sections : null,
    description: row.description ?? '',
    agent: {
      ownerId: row.agentOwnerId ?? null,
      ownerName: row.agentOwnerName || null,
      host: row.agentHost ?? '',
      model: row.agentModel ?? '',
    },
  };
}

/** Прочитать одного пользователя аккаунта как AdminUser; null если нет. */
async function fetchUser(acc: number, id: number, db: Db = pool): Promise<AdminUser | null> {
  const row = (await db.query(
    `${USER_SELECT} WHERE u.account_id = $1 AND u.id = $2`,
    [acc, id]
  )).rows[0] as UserRow | undefined;
  return row ? toAdminUser(row) : null;
}

/** Сколько владельцев (owner, type='user') в аккаунте. */
async function ownerCount(acc: number, db: Db = pool): Promise<number> {
  const row = (await db.query(
    `SELECT count(*)::int AS n FROM users
      WHERE account_id = $1 AND role = 'owner' AND type = 'user'`,
    [acc]
  )).rows[0] as { n: number } | undefined;
  return row?.n ?? 0;
}

// ─── Чтение ───────────────────────────────────────────────────────────────────

/** Все пользователи аккаунта (с адресом ящика), сортировка по login. */
export async function listUsers(): Promise<AdminUser[]> {
  const acc = await accountId();
  const rows = (await pool.query(
    `${USER_SELECT} WHERE u.account_id = $1 ORDER BY u.login`,
    [acc]
  )).rows as UserRow[];
  return rows.map(toAdminUser);
}

// ─── Создание ───────────────────────────────────────────────────────────────────

/**
 * Создать пользователя (type='user', status='active') и, если createMailbox!==false,
 * сразу завести почтовый ящик. Опционально привязать к команде teamId. Все шаги в
 * одной транзакции. Возвращает созданного AdminUser (с адресом ящика).
 */
/**
 * Настройки агента к виду для записи. У человека они обнуляются: это не
 * «пока не заполнили», а «неприменимо», и то же самое требует CHECK в базе.
 */
function agentColumns(kind: UserKind, input: AgentProfileInput | undefined): {
  ownerId: number | null; host: string; model: string;
} {
  if (kind !== 'agent') return { ownerId: null, host: '', model: '' };
  return {
    ownerId: input?.ownerId ?? null,
    host: (input?.host ?? '').trim().slice(0, 200),
    model: (input?.model ?? '').trim().slice(0, 200),
  };
}

/** Ответственный за агента — существующий человек этого же аккаунта. */
async function assertAgentOwner(
  c: { query: (q: string, v: unknown[]) => Promise<{ rows: unknown[] }> },
  acc: number, ownerId: number | null
): Promise<void> {
  if (ownerId == null) return;
  const r = await c.query(
    `SELECT 1 FROM users WHERE id = $1 AND account_id = $2 AND kind <> 'agent'`,
    [ownerId, acc]
  );
  if (!r.rows.length) throw httpError(400, 'Ответственный за агента не найден или сам является агентом');
}

export async function createUser(input: CreateUserInput): Promise<AdminUser> {
  if (input.password.length < PASSWORD_MIN_LEN) {
    throw httpError(400, t('Пароль должен быть не короче {v0} символов', { v0: PASSWORD_MIN_LEN }));
  }
  if (input.password.length > PASSWORD_MAX_LEN) {
    throw httpError(400, t('{v0}: не длиннее {v1} символов', { v0: 'Пароль', v1: PASSWORD_MAX_LEN }));
  }
  const { password: _password, ...rest } = input;
  return createUserWithHash({ ...rest, passwordHash: await hashPassword(input.password) });
}

/** То же создание, но пароль приходит уже хешем — путь одобрения заявки на
 *  регистрацию: плейнтекст-пароля на этом этапе больше не существует. */
export interface CreateUserWithHashInput extends Omit<CreateUserInput, 'password'> {
  passwordHash: string;
}

export interface CreateUserWithHashOptions {
  /** Выполнить создание в существующей транзакции (например, при одобрении заявки #651). */
  client?: Db;
  /** Переопределение глобальной БД для проверки уникальности входа (в unit-тестах). */
  identityDb?: Db;
}

export async function createUserWithHash(
  input: CreateUserWithHashInput,
  options?: CreateUserWithHashOptions,
): Promise<AdminUser> {
  const acc = await accountId();
  const preDb: Db = options?.client ?? pool;

  const login = input.login.trim();
  if (login.length === 0) throw httpError(400, 'Не указан логин');
  const name = input.name.trim();
  if (name.length === 0) throw httpError(400, 'Не указано имя');
  const email = normalizeEmail(input.email);
  // Фамилия-повтор имени, логина или почты не сохраняется (жучок №234).
  const surname = distinctSurname(name, input.surname, login, email);
  const role = normalizeRole(input.role);
  const kind = normalizeKind(input.kind);
  assertKindRole(kind, role);
  // Агенту ящик не заводим: он не читает и не пишет писем, а пустой ящик
  // в списке почты выглядит как забытый сотрудник.
  const createMailbox = input.createMailbox === true
    || (input.createMailbox !== false && kind !== 'agent');
  // Адрес из формы проверяем до вставки: битый — 400, а не ящик с двумя «@».
  const mailboxAddress = createMailbox ? explicitMailboxAddress(input.mailboxAddress) : null;
  const description = (input.description ?? '').trim();
  const phone = profileText(input.phone, 50, 'Телефон');
  const jobTitle = profileText(input.jobTitle, 200, 'Должность');
  const department = profileText(input.department, 200, 'Подразделение');
  const agent = agentColumns(kind, input.agent);
  // Владельца разделы не ограничивают (см. sectionsOfUser) — хранить набор,
  // который всё равно не действует, незачем.
  const sections = input.sections == null || role === 'owner'
    ? null
    : JSON.stringify(normalizeSections(input.sections));

  // Уникальность логина в аккаунте (UNIQUE(account_id, login) — но проверяем заранее
  // для понятной 400-ошибки вместо 500 на нарушении ограничения).
  const dup = (await preDb.query(
    'SELECT 1 FROM users WHERE account_id = $1 AND lower(login) = lower($2) LIMIT 1',
    [acc, login]
  )).rows[0] as { '?column?': number } | undefined;
  if (dup) throw httpError(400, 'Пользователь с таким логином уже существует');

  const passwordHash = input.passwordHash;

  const insertWork = async (c: Db): Promise<number> => {
    const identityChecks: { value: string; message: string }[] = [
      { value: login, message: t('Этот логин уже используется для входа. Укажите другой логин') },
    ];
    if (email != null) {
      identityChecks.push({ value: email, message: t('Этот e-mail уже используется для входа. Укажите другой адрес') });
    }
    await assertLoginIdentitiesFree(c, identityChecks, null, options?.identityDb);
    await assertAgentOwner(c, acc, agent.ownerId);
    let inserted: { id: number } | undefined;
    try {
      inserted = (await c.query(
        `INSERT INTO users (account_id, login, email, name, surname, password_hash, type, status,
                            role, kind, sections, description, agent_owner_id, agent_host, agent_model,phone,job_title,department)
         VALUES ($1, $2, $3, $4, $5, $6, 'user', 'active', $7, $8, $9::jsonb, $10, $11, $12, $13,$14,$15,$16)
         RETURNING id`,
        [acc, login, email, name, surname, passwordHash, role, kind, sections,
         description, agent.ownerId, agent.host, agent.model,phone,jobTitle,department]
      )).rows[0] as { id: number } | undefined;
    } catch (err) {
      const constraint = uniqueViolationConstraint(err);
      if (constraint !== null) {
        if (constraint.includes('email')) {
          throw httpError(409, t('Этот e-mail уже используется для входа. Укажите другой адрес'));
        }
        throw httpError(409, t('Пользователь с таким логином уже существует'));
      }
      throw err;
    }
    if (!inserted) throw httpError(500, 'Не удалось создать пользователя');
    const id = Number(inserted.id);

    if (createMailbox) {
      const address = mailboxAddress ?? `${localPart(login, id)}${MAIL_DOMAIN}`;
      // Занятый адрес не «склеивается» с чужим ящиком: введённый вручную —
      // 409, адрес по логину — user<id>@ (аудит почты 16.10.2026, M13).
      await claimMailbox(c, {
        accountId: acc, userId: id, address, displayName: displayNameOf(name, surname),
        explicit: mailboxAddress != null,
      });
    }

    if (input.teamId != null) {
      // Команда должна принадлежать аккаунту (изоляция). ON CONFLICT — идемпотентно.
      const team = (await c.query(
        'SELECT 1 FROM teams WHERE id = $1 AND account_id = $2',
        [input.teamId, acc]
      )).rows[0] as { '?column?': number } | undefined;
      if (!team) throw httpError(400, 'Команда не найдена');
      await c.query(
        `INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)
         ON CONFLICT (team_id, user_id) DO NOTHING`,
        [input.teamId, id]
      );
    }

    await auditPermissionChange('users.access.created', `user:${id}`, null, { role, kind, sections: sections ? JSON.parse(sections) : null }, c);
    return id;
  };

  const userId = options?.client ? await insertWork(options.client) : await tx(insertWork);

  const created = await fetchUser(acc, userId, options?.client ?? pool);
  if (!created) throw httpError(500, 'Пользователь не найден после создания');
  return created;
}

// ─── Обновление ───────────────────────────────────────────────────────────────

/**
 * Обновить переданные поля пользователя (пароль → хеш). Защита последнего owner:
 * если пользователь — единственный owner и роль меняется на не-owner → 400.
 * Возвращает обновлённого AdminUser. Несуществующий пользователь → 404.
 *
 * actorRole обязателен намеренно: роль владельца вправе выдавать и снимать
 * только владелец, и забытая точка вызова должна ломать сборку, а не тихо
 * пропускать повышение прав.
 */
/** Кто меняет: для журнала безопасности (см. AuditActor ниже). */
export interface AuditActor {
  login: string;
  ip: string;
  userAgent?: string | null;
}

export async function updateUser(
  id: number, patch: UpdateUserPatch, actorRole: UserRole, actor?: AuditActor,
  identityDb?: Db,
): Promise<AdminUser> {
  const acc = await accountId();

  const current = (await pool.query(
    'SELECT id, role, kind, email FROM users WHERE account_id = $1 AND id = $2',
    [acc, id]
  )).rows[0] as { id: number; role: UserRole; kind: UserKind; email?: string | null } | undefined;
  if (!current) throw httpError(404, 'Пользователь не найден');

  if (patch.role !== undefined) assertMayChangeRole(actorRole, current.role, patch.role);

  // Пара «тип + роль» проверяется в ИТОГОВОМ виде, а не по патчу: сменить можно
  // как одно, так и другое, и запрет должен ловить обе последовательности —
  // и «сделать клиента админом», и «сделать админа клиентом».
  assertKindRole(patch.kind ?? current.kind, patch.role ?? current.role);

  // Защита последнего owner: понижение единственного владельца запрещено.
  if (patch.role !== undefined && current.role === 'owner' && patch.role !== 'owner') {
    if ((await ownerCount(acc)) <= 1) {
      throw httpError(400, 'Нельзя снять роль с последнего владельца');
    }
  }

  const sets: string[] = [];
  const vals: unknown[] = [];

  if (patch.name !== undefined) {
    const name = patch.name.trim();
    if (name.length === 0) throw httpError(400, 'Имя не может быть пустым');
    sets.push(`name = $${vals.push(name)}`);
  }
  if (patch.surname !== undefined) {
    sets.push(`surname = $${vals.push(patch.surname.trim())}`);
  }
  const nextEmail = patch.email !== undefined ? normalizeEmail(patch.email) : undefined;
  if (patch.email !== undefined) {
    sets.push(`email = $${vals.push(nextEmail)}`);
  }
  if (patch.role !== undefined) {
    if (!VALID_ROLES.includes(patch.role)) throw httpError(400, 'Недопустимая роль');
    sets.push(`role = $${vals.push(patch.role)}`);
  }
  if (patch.kind !== undefined) {
    if (!VALID_KINDS.includes(patch.kind)) throw httpError(400, 'Недопустимый тип учётной записи');
    sets.push(`kind = $${vals.push(patch.kind)}`);
  }
  if (patch.status !== undefined) {
    const status = patch.status.trim();
    if (status.length === 0) throw httpError(400, 'Статус не может быть пустым');
    sets.push(`status = $${vals.push(status)}`);
  }
  if (patch.sections !== undefined) {
    /*
     * Неизвестный ключ раздела — отказ, а не «закрыть всё».
     *
     * normalizeSections молча выбрасывает то, чего нет в каталоге: запрос
     * «оставить только задачи» с ключом 'tasks' давал пустой список, то есть
     * закрывал сотруднику вообще все разделы — противоположность намерению.
     */
    if (Array.isArray(patch.sections) && patch.sections.length > 0) {
      const known = new Set(SECTIONS.map((s) => s.key));
      const unknown = patch.sections.filter((k) => !known.has(k));
      if (unknown.length) {
        throw httpError(
          400,
          t('Неизвестные разделы: {v0}. Допустимые: {v1}', { v0: unknown.join(', '), v1: SECTIONS.map((s) => s.key).join(', ') })
        );
      }
    }
    // Владельца разделы не ограничивают (см. sectionsOfUser): чтобы не хранить
    // набор, который всё равно не действует, для owner пишем NULL.
    const isOwner = (patch.role ?? current.role) === 'owner';
    const value = patch.sections === null || isOwner
      ? null
      : JSON.stringify(normalizeSections(patch.sections));
    sets.push(`sections = $${vals.push(value)}::jsonb`);
  }
  if (patch.password !== undefined) {
    if (patch.password.length < PASSWORD_MIN_LEN) {
      throw httpError(400, t('Пароль должен быть не короче {v0} символов', { v0: PASSWORD_MIN_LEN }));
    }
    if (patch.password.length > PASSWORD_MAX_LEN) {
      throw httpError(400, t('{v0}: не длиннее {v1} символов', { v0: 'Пароль', v1: PASSWORD_MAX_LEN }));
    }
    sets.push(`password_hash = $${vals.push(await hashPassword(patch.password))}`);
  }
  if (patch.description !== undefined) {
    sets.push(`description = $${vals.push(patch.description.trim())}`);
  }
  for (const [key, column, maximum, label] of [
    ['phone', 'phone', 50, 'Телефон'], ['jobTitle', 'job_title', 200, 'Должность'], ['department', 'department', 200, 'Подразделение'],
  ] as const) {
    if (patch[key] !== undefined) sets.push(`${column} = $${vals.push(profileText(patch[key], maximum, label))}`);
  }
  // Настройки агента переписываем целиком, когда пришли они сами или сменился
  // тип: перевод агента в люди обязан их обнулить, иначе CHECK отобьёт UPDATE.
  const kindAfter = patch.kind ?? current.kind;
  if (patch.agent !== undefined || (patch.kind !== undefined && patch.kind !== current.kind)) {
    const agent = agentColumns(kindAfter, patch.agent);
    await assertAgentOwner(pool, acc, agent.ownerId);
    if (agent.ownerId === id) throw httpError(400, 'Агент не может отвечать сам за себя');
    sets.push(`agent_owner_id = $${vals.push(agent.ownerId)}`);
    sets.push(`agent_host = $${vals.push(agent.host)}`);
    sets.push(`agent_model = $${vals.push(agent.model)}`);
  }

  let txOutcome: {
    login: string | null;
    roleBefore: UserRole;
    emailChanged: boolean;
    previousEmail: string | null;
    nextEmail: string | null;
    revokedSessions: number;
  } | null = null;

  if (sets.length > 0) {
    vals.push(acc);
    const accIdx = vals.length;
    vals.push(id);
    const idIdx = vals.length;
    txOutcome = await tx(async (db) => {
      const before = (await db.query(
        'SELECT role, kind, status, sections, email, login FROM users WHERE account_id=$1 AND id=$2 FOR UPDATE',
        [acc, id],
      )).rows[0] as {
        role: UserRole;
        kind: UserKind;
        status: string;
        sections: string[] | null;
        email?: string | null;
        login?: string | null;
      } | undefined;
      if (!before) throw httpError(404, 'Пользователь не найден');

      // Повторно проверяем права, пару kind+role и защиту последнего владельца
      // по актуальной строке под FOR UPDATE (защита от TOCTOU).
      if (patch.role !== undefined) assertMayChangeRole(actorRole, before.role, patch.role);
      if (actorRole !== 'owner' && before.role === 'owner') {
        throw httpError(403, 'Учётную запись владельца может менять только владелец');
      }
      assertKindRole(patch.kind ?? before.kind, patch.role ?? before.role);
      if (patch.role !== undefined && before.role === 'owner' && patch.role !== 'owner') {
        if ((await ownerCount(acc, db)) <= 1) {
          throw httpError(400, 'Нельзя снять роль с последнего владельца');
        }
      }

      // Сравниваем новый e-mail с актуальным before.email внутри транзакции,
      // а не с устаревшим снимком current.email до FOR UPDATE.
      const previousEmail = normalizeEmail(before.email);
      const effectiveNextEmail = patch.email !== undefined ? (nextEmail ?? null) : previousEmail;
      const emailChanged = patch.email !== undefined && effectiveNextEmail !== previousEmail;

      if (emailChanged && effectiveNextEmail != null) {
        await assertLoginIdentitiesFree(
          db,
          [{ value: effectiveNextEmail, message: t('Этот e-mail уже используется для входа. Укажите другой адрес') }],
          { accountId: acc, userId: id },
          identityDb,
        );
      }

      let after;
      try {
        after = (await db.query(
          `UPDATE users SET ${sets.join(', ')} WHERE account_id = $${accIdx} AND id = $${idIdx} RETURNING role,kind,status,sections`, vals,
        )).rows[0];
      } catch (err) {
        if (uniqueViolationConstraint(err) !== null) {
          throw httpError(409, t('Этот e-mail уже используется для входа. Укажите другой адрес'));
        }
        throw err;
      }

      let revokedSessions = 0;
      const shouldRevokeSessions =
        patch.password !== undefined
        || (patch.status !== undefined && patch.status !== 'active')
        || (emailChanged && effectiveNextEmail != null);
      if (shouldRevokeSessions) {
        // При админской смене пароля, деактивации или смене адреса входа
        // немедленно отзываем все активные сессии пользователя.
        const delRes = await db.query('DELETE FROM sessions WHERE account_id = $1 AND user_id = $2', [acc, id]);
        revokedSessions = delRes?.rowCount ?? 0;
      }

      const beforeAccess = {
        role: before.role,
        kind: before.kind,
        status: before.status,
        sections: before.sections,
      };
      if (changedSettingKeys(beforeAccess, after).length) {
        await auditPermissionChange('users.access.changed', `user:${id}`, beforeAccess, after, db);
      }

      return {
        login: typeof before.login === 'string' && before.login ? before.login : null,
        roleBefore: before.role,
        emailChanged,
        previousEmail,
        nextEmail: effectiveNextEmail,
        revokedSessions,
      };
    });
  }

  if (txOutcome?.emailChanged && txOutcome.nextEmail != null) {
    const authPayload = {
      login: txOutcome.login ?? String(id),
      ip: actor?.ip ?? '',
      accountId: acc,
      userAgent: actor?.userAgent ?? null,
      details: {
        userId: id,
        from: maskEmail(txOutcome.previousEmail),
        to: maskEmail(txOutcome.nextEmail),
        revokedSessions: txOutcome.revokedSessions,
        by: actor?.login ?? 'система',
      },
    };
    if (identityDb) await recordAuthEvent('email_changed', authPayload, identityDb);
    else await recordAuthEvent('email_changed', authPayload);
  }

  /*
   * Смена роли — событие безопасности, а не просто правка карточки.
   *
   * Повышение до администратора не оставляло следа нигде: в журнале входов
   * его не было, а в карточке пользователя видно только текущее состояние.
   * Через месяц на вопрос «кто дал ему права» ответить было нечем.
   */
  const roleBefore = txOutcome?.roleBefore ?? current.role;
  if (patch.role !== undefined && patch.role !== roleBefore) {
    const targetLogin = txOutcome?.login ?? (await pool.query(
      'SELECT login FROM users WHERE id = $1 AND account_id = $2', [id, acc]
    )).rows[0]?.login;
    await recordAuthEvent('role_changed', {
      login: targetLogin ?? String(id),
      ip: actor?.ip ?? '',
      accountId: acc,
      userAgent: actor?.userAgent ?? null,
      details: { userId: id, from: roleBefore, to: patch.role, by: actor?.login ?? 'система' },
    });
  }

  /*
   * Имя в почтовом ящике идёт следом за именем сотрудника.
   *
   * Отображаемое имя ящика — это то, что видит получатель письма в поле «От».
   * Оно записывалось один раз при заведении и больше не менялось: сотрудника
   * переименовали, а письма продолжали уходить от прежнего имени. На боевом
   * так и было: пользователь «Иван Петров», а в письмах «Admin User».
   */
  if (patch.name !== undefined || patch.surname !== undefined) {
    const who = (await pool.query(
      'SELECT name, surname FROM users WHERE id=$1 AND account_id=$2', [id, acc]
    )).rows[0] as { name: string; surname: string } | undefined;
    const nextName = patch.name !== undefined ? patch.name.trim() : (who?.name ?? '');
    const nextSurname = patch.surname !== undefined ? patch.surname.trim() : (who?.surname ?? '');
    await pool.query(
      'UPDATE email_mailboxes SET display_name = $3 WHERE account_id = $1 AND user_id = $2',
      [acc, id, displayNameOf(nextName, nextSurname)]
    );
  }

  const updated = await fetchUser(acc, id);
  if (!updated) throw httpError(404, 'Пользователь не найден');
  return updated;
}

/** Сбросить пароль пользователя (хеш + update + отзыв всех сессий). Отдельный метод для ясности. */
export async function resetPassword(id: number, password: string): Promise<AdminUser> {
  if (password.length < PASSWORD_MIN_LEN) {
    throw httpError(400, t('Пароль должен быть не короче {v0} символов', { v0: PASSWORD_MIN_LEN }));
  }
  if (password.length > PASSWORD_MAX_LEN) {
    throw httpError(400, t('{v0}: не длиннее {v1} символов', { v0: 'Пароль', v1: PASSWORD_MAX_LEN }));
  }
  const acc = await accountId();
  const passwordHash = await hashPassword(password);
  await tx(async (db) => {
    const updated = (await db.query(
      'UPDATE users SET password_hash = $1 WHERE account_id = $2 AND id = $3 RETURNING id',
      [passwordHash, acc, id]
    )).rows[0] as { id: number } | undefined;
    if (!updated) throw httpError(404, 'Пользователь не найден');
    await db.query('DELETE FROM sessions WHERE account_id = $1 AND user_id = $2', [acc, id]);
  });
  const user = await fetchUser(acc, id);
  if (!user) throw httpError(404, 'Пользователь не найден');
  return user;
}

// ─── Удаление ─────────────────────────────────────────────────────────────────

/**
 * Удалить пользователя. Защита последнего owner (→ 400). Ящики/членство/сессии
 * уходят каскадом, НО записи/действия (records.author_id и т.п.) ссылаются на users
 * с NO ACTION — если у пользователя есть авторский контент, удаление невозможно:
 * возвращаем понятную 409 с предложением деактивировать (без утечки текста ошибки БД).
 */
export async function deleteUser(id: number): Promise<{ ok: true }> {
  const acc = await accountId();
  const current = (await pool.query(
    'SELECT id, role FROM users WHERE account_id = $1 AND id = $2',
    [acc, id]
  )).rows[0] as { id: number; role: UserRole } | undefined;
  if (!current) throw httpError(404, 'Пользователь не найден');

  if (current.role === 'owner' && (await ownerCount(acc)) <= 1) {
    throw httpError(400, 'Нельзя удалить последнего владельца');
  }

  /*
   * Удаляем вместе со следами, которые не являются работой человека.
   *
   * Пользователь, который только зашёл, удалиться не мог: мешало событие
   * входа в domain_events. Отказ «у пользователя есть записи или действия»
   * был неправдой — записей у него не было ни одной. Работу (записи,
   * комментарии, назначения) по-прежнему не трогаем: там отказ по делу.
   */
  const traces = (await pool.query(
    `SELECT
       (SELECT count(*) FROM records WHERE author_id = $1)::int AS records,
       (SELECT count(*) FROM record_actions WHERE author_id = $1)::int AS actions,
       (SELECT count(*) FROM record_assignees WHERE user_id = $1)::int AS assignments`,
    [id]
  )).rows[0] as { records: number; actions: number; assignments: number };

  if (traces.records + traces.actions + traces.assignments > 0) {
    throw httpError(
      409,
      `Нельзя удалить: у пользователя есть записи (${traces.records}), действия (${traces.actions}) `
      + `и назначения (${traces.assignments}). Деактивируйте пользователя вместо удаления.`
    );
  }

  try {
    await tx(async (c) => {
      // Служебные следы — журнал событий: он про систему, а не про работу.
      await c.query('UPDATE domain_events SET actor_id = NULL WHERE actor_id = $1', [id]);
      await c.query('DELETE FROM users WHERE account_id = $1 AND id = $2', [acc, id]);
    });
  } catch (e) {
    // 23503 = foreign_key_violation: остались связи, которых мы не ожидали.
    if (e && typeof e === 'object' && (e as { code?: string }).code === '23503') {
      throw httpError(409, 'Нельзя удалить: у пользователя есть связанные записи или действия. Деактивируйте пользователя вместо удаления.');
    }
    throw e;
  }
  return { ok: true };
}

// ─── Почтовый ящик существующему пользователю ───────────────────────────────────

/**
 * Завести почтовый ящик существующему пользователю (кнопка «завести ящик»). Если
 * ящик уже есть — возвращает существующий адрес (идемпотентно). address по умолчанию
 * `${localPart(login)}@avateam.ru`. Несуществующий пользователь → 404.
 */
export async function ensureMailbox(
  userId: number, address?: string, displayName?: string
): Promise<{ email: string }> {
  const acc = await accountId();

  const user = (await pool.query(
    'SELECT id, login, name, surname FROM users WHERE account_id = $1 AND id = $2',
    [acc, userId]
  )).rows[0] as { id: number; login: string; name: string; surname: string } | undefined;
  if (!user) throw httpError(404, 'Пользователь не найден');
  const explicitAddress = explicitMailboxAddress(address);

  // Уже есть ящик? — вернуть его (не плодим адреса).
  const existing = (await pool.query(
    `SELECT email_address AS email FROM email_mailboxes
      WHERE account_id = $1 AND user_id = $2 ORDER BY id LIMIT 1`,
    [acc, userId]
  )).rows[0] as { email: string } | undefined;
  if (existing) return { email: existing.email };

  const emailAddress = explicitAddress ?? `${localPart(user.login, Number(user.id))}${MAIL_DOMAIN}`;
  const display =
    displayName && displayName.trim().length > 0
      ? displayName.trim()
      : displayNameOf(user.name, user.surname);

  // Было: ON CONFLICT … DO UPDATE возвращал ЧУЖОЙ ящик, если адрес занят
  // (аудит почты 16.10.2026, M13). Стало: свой или 409/запасной user<id>@.
  const created = await claimMailbox(pool, {
    accountId: acc, userId, address: emailAddress, displayName: display,
    explicit: explicitAddress != null,
  });
  return { email: created.address };
}

/**
 * Сменить адрес существующего ящика пользователя (репорт №14: в списке был
 * виден ящик, а форма правила e-mail — и «почта не менялась»). Письма привязаны
 * к ящику по id, так что переименование их не теряет. Занятый адрес → 409.
 */
export async function renameMailbox(userId: number, rawAddress: string): Promise<{ email: string }> {
  const acc = await accountId();
  const normalized = normalizeMailboxAddress(rawAddress);
  if (!normalized.ok) throw httpError(400, normalized.error);

  const existing = (await pool.query(
    `SELECT id, email_address AS email FROM email_mailboxes
      WHERE account_id = $1 AND user_id = $2 ORDER BY id LIMIT 1`,
    [acc, userId]
  )).rows[0] as { id: number; email: string } | undefined;
  if (!existing) throw httpError(404, 'У пользователя нет почтового ящика');
  if (existing.email === normalized.address) return { email: existing.email };

  const taken = (await pool.query(
    'SELECT 1 FROM email_mailboxes WHERE account_id = $1 AND email_address = $2 AND id <> $3',
    [acc, normalized.address, existing.id]
  )).rowCount;
  if (taken) throw httpError(409, 'Этот адрес уже занят другим ящиком');

  const updated = (await pool.query(
    `UPDATE email_mailboxes SET email_address = $3
      WHERE id = $1 AND account_id = $2
      RETURNING email_address AS email`,
    [existing.id, acc, normalized.address]
  )).rows[0] as { email: string } | undefined;
  if (!updated) throw httpError(500, 'Не удалось сменить адрес ящика');
  return { email: updated.email };
}

// ─── Список ящиков (вкладка «Почтовые ящики») ───────────────────────────────────

/** Все почтовые ящики аккаунта с именем владельца, сортировка по адресу. */
export async function listMailboxes(): Promise<AdminMailbox[]> {
  const acc = await accountId();
  const rows = (await pool.query(
    `SELECT em.id, em.user_id AS "userId",
            COALESCE(NULLIF(TRIM(u.name || ' ' || u.surname), ''), u.login) AS "userName",
            em.email_address AS email, em.display_name AS "displayName"
       FROM email_mailboxes em
       JOIN users u ON u.id = em.user_id
      WHERE em.account_id = $1
      ORDER BY em.email_address`,
    [acc]
  )).rows as { id: number; userId: number; userName: string; email: string; displayName: string | null }[];
  return rows.map((r): AdminMailbox => ({
    id: Number(r.id),
    userId: Number(r.userId),
    userName: r.userName,
    email: r.email,
    displayName: r.displayName,
  }));
}
