import { MAILBOX_AUDIT_LABELS } from '../lib/mailbox-audit-labels';
import { i18n, intlLocale, t } from '@/i18n';

export interface UserPresence {
  userId: number; online: boolean; lastActiveAt: string | null; lastLoginAt: string | null; lastApiAt: string | null;
  /** browser — видимая вкладка ERP, api — запросы по ключу (MCP), null — не в сети. */
  via?: 'browser' | 'api' | null;
}
/** Окно «В сети» — одно для всех, как на сервере (user-activity.ts). */
export const PRESENCE_WINDOW_MINUTES = 5;
export const PRESENCE_HINT = i18n('«В сети» — работа в открытой вкладке ERP или запросы по API (MCP) за последние 5 минут.');
export function presenceText(presence: UserPresence | null | undefined, unknown = t('Нет данных о присутствии')): string {
  if (!presence) return unknown;
  if (!presence.online) return t('Не в сети');
  return presence.via === 'api' ? t('В сети · по API') : t('В сети');
}
export interface UserActivity {
  /** role — чтобы знать, можно ли завершить сессии (владельца — только владелец). */
  user: { id: number; login: string; name: string; surname: string; role?: 'owner' | 'admin' | 'member' };
  summary: { eventCount: number; loginCount: number; viewCount: number; actionCount: number; activeDays: number };
  items: { id: string; kind: string; type: string; at: string; recordId: number | null; recordTitle: string | null;
    objectTypeName: string | null; view: string | null; ip: string | null; userAgent: string | null }[];
  hasMore: boolean;
  sessionCount: number;
  sessions: { id: number; createdAt: string; lastActiveAt: string | null; expiresAt: string; userAgent: string | null; ip?: string | null }[];
}
export function activityDate(value: string | null | undefined): string {
  return value ? new Date(value).toLocaleString(intlLocale(), { dateStyle: 'short', timeStyle: 'short' }) : t('Нет данных');
}
export const ACTIVITY_LABELS: Record<string, string> = {
  ...MAILBOX_AUDIT_LABELS,
  login_success: i18n('Вход в систему'), logout: i18n('Выход из системы'), login_failed: i18n('Неудачная попытка входа'),
  locked: i18n('Вход заблокирован'), ip_blocked: i18n('Вход с запрещённого IP'), page_view: i18n('Просмотр'),
  password_changed: i18n('Пароль изменён'), email_changed: i18n('E-mail изменён'), session_revoked: i18n('Сессия завершена'),
  call_recording_played: i18n('Прослушана запись разговора'),
  sessions_revoked_others: i18n('Выход на других устройствах'), sessions_revoked_by_admin: i18n('Сессии завершены администратором'),
  'record.created': i18n('Создана запись'), 'record.updated': i18n('Изменена запись'), 'record.deleted': i18n('Удалена запись'),
  'record.restored': i18n('Восстановлена запись'), 'record.status_changed': i18n('Изменён статус'),
  'record.field_changed': i18n('Изменено поле'), 'record.comment_added': i18n('Добавлен комментарий'),
  'action.added': i18n('Действие в ленте'),
  'record.assignee_added': i18n('Назначен участник'), 'record.assignee_removed': i18n('Удалён участник'),
  'record.assignee_changed': i18n('Сменён исполнитель'),
  'message.received': i18n('Получено сообщение'), 'message.sent': i18n('Отправлено сообщение'),
  'data_tag.entry.created': i18n('Добавлена строка аналитики'), 'data_tag.entry.updated': i18n('Изменена строка аналитики'),
  'data_tag.entry.deleted': i18n('Удалена строка аналитики'),
};
export const VIEW_LABELS: Record<string, string> = {
  overview: i18n('Обзор'), admin: i18n('Администрирование'), dev: i18n('Разработка'), mail: i18n('Почта'),
  task: i18n('Задачи'), deal: i18n('Сделки'), contract: i18n('Договоры'), contact: i18n('Контакты'), counterparty: i18n('Контрагенты'),
  project: i18n('Проекты'), calendar: i18n('Календарь'), chronicle: i18n('Хроника'), reports: i18n('Отчёты'),
  settings: i18n('Настройки'), channels: i18n('Каналы'), finance: i18n('Финансы'), trash: i18n('Корзина'), assistant: i18n('Ассистент'),
};
