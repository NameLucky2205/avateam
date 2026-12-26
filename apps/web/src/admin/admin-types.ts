// Типы раздела «Администрирование платформы».
// Контракт согласован с бэкендом (admin-роуты + users.ts), который готовится
// параллельно. Все строковые union-роли совпадают с Role из '@/auth'.
import type { Role } from '@/auth';

/**
 * Тип учётной записи. Отдельная от роли ось: роль — объём прав внутри компании,
 * kind — свой человек или внешний. Клиент не видит внутренние комментарии и не
 * может быть администратором (миграция 0067).
 */
export type UserKind = 'staff' | 'client' | 'agent';

/** Настройки программного исполнителя. У человека все поля пусты. */
export interface AgentProfile {
  /** Человек, отвечающий за действия агента. */
  ownerId: number | null;
  ownerName: string | null;
  /** Где физически живёт: машина или сервер. */
  host: string;
  /** Среда и модель, например «Claude Code, Opus». */
  model: string;
}

/** Ключ доступа агента — для сводки активности в его карточке. */
export interface AgentKey {
  id: number;
  name: string;
  lastUsedAt: string | null;
  createdAt: string;
  /** До какого момента ключ действует (№60679). */
  expiresAt: string;
  expiryState: 'active' | 'expiring' | 'expired';
}

/** Пользователь платформы в админ-таблице. */
export interface AdminUser {
  id: number;
  login: string;
  name: string;
  surname: string;
  email: string | null;
  role: Role;
  kind: UserKind;
  /** Производное от kind: сотрудник видит внутренние комментарии. */
  isStaff: boolean;
  avatarUrl?: string | null;
  avatarVersion?: number;
  status: string;
  /** Адрес заведённого почтового ящика либо null, если ящика нет. */
  mailbox: string | null;
  /** Открытые разделы; null — все. Владельца ограничения не касаются. */
  sections?: string[] | null;
  /** Свободное описание: чем занят человек, что поручают агенту. */
  description: string;
  phone?: string;
  jobTitle?: string;
  department?: string;
  agent: AgentProfile;
}

/** Заявка на регистрацию: одобряется с назначением роли или отклоняется. */
export interface SignupRequest {
  id: number;
  login: string;
  name: string;
  surname: string;
  email: string | null;
  comment: string | null;
  status: 'pending' | 'approved' | 'rejected';
  rejectReason: string | null;
  createdAt: string;
  decidedAt: string | null;
}

/** Запись списка почтовых ящиков. */
export interface AdminMailbox {
  id: number;
  userId: number;
  userName: string;
  email: string;
  displayName: string;
}

/** Команда (для выбора при создании пользователя). */
export interface AdminTeam {
  id: number;
  name: string;
}

/** Тело создания пользователя. */
export interface CreateUserBody {
  login: string;
  password: string;
  name: string;
  surname?: string;
  email?: string;
  role?: Role;
  kind?: UserKind;
  createMailbox?: boolean;
  mailboxAddress?: string;
  teamId?: number;
  /** null — все разделы; массив ключей — только эти. */
  sections?: string[] | null;
  description?: string;
  phone?: string;
  jobTitle?: string;
  department?: string;
  agent?: { ownerId?: number | null; host?: string; model?: string };
}

/** Тело частичного обновления пользователя. */
export interface UpdateUserBody {
  name?: string;
  surname?: string;
  email?: string | null;
  role?: Role;
  kind?: UserKind;
  status?: string;
  password?: string;
  /** null — все разделы; массив ключей — только эти. */
  sections?: string[] | null;
  description?: string;
  phone?: string;
  jobTitle?: string;
  department?: string;
  agent?: { ownerId?: number | null; host?: string; model?: string };
}

/** Роль, назначаемая через форму (owner не выдаём из UI). */
export type AssignableRole = Extract<Role, 'admin' | 'member'>;
