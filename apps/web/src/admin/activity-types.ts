import { MAILBOX_AUDIT_LABELS } from '../lib/mailbox-audit-labels';

export interface UserPresence {
  userId: number; online: boolean; lastActiveAt: string | null; lastLoginAt: string | null; lastApiAt: string | null;
  /** browser — видимая вкладка ERP, api — запросы по ключу (MCP), null — не в сети. */
  via?: 'browser' | 'api' | null;
}
/** Окно «В сети» — одно для всех, как на сервере (user-activity.ts). */
export const PRESENCE_WINDOW_MINUTES = 5;
export const PRESENCE_HINT = `«В сети» — работа в открытой вкладке ERP или запросы по API (MCP) за последние ${PRESENCE_WINDOW_MINUTES} минут.`;
export function presenceText(presence: UserPresence | null | undefined, unknown = 'Нет данных о присутствии'): string {
  if (!presence) return unknown;
  if (!presence.online) return 'Не в сети';
  return presence.via === 'api' ? 'В сети · по API' : 'В сети';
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
  return value ? new Date(value).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' }) : 'Нет данных';
}
export const ACTIVITY_LABELS: Record<string, string> = {
  ...MAILBOX_AUDIT_LABELS,
  login_success: 'Вход в систему', logout: 'Выход из системы', login_failed: 'Неудачная попытка входа',
  locked: 'Вход заблокирован', ip_blocked: 'Вход с запрещённого IP', page_view: 'Просмотр',
  password_changed: 'Пароль изменён', email_changed: 'E-mail изменён', session_revoked: 'Сессия завершена',
  call_recording_played: 'Прослушана запись разговора',
  sessions_revoked_others: 'Выход на других устройствах', sessions_revoked_by_admin: 'Сессии завершены администратором',
  'record.created': 'Создана запись', 'record.updated': 'Изменена запись', 'record.deleted': 'Удалена запись',
  'record.restored': 'Восстановлена запись', 'record.status_changed': 'Изменён статус',
  'record.field_changed': 'Изменено поле', 'record.comment_added': 'Добавлен комментарий',
  'record.assignee_added': 'Назначен участник', 'record.assignee_removed': 'Удалён участник',
  'message.received': 'Получено сообщение', 'message.sent': 'Отправлено сообщение',
  'data_tag.entry.created': 'Добавлена строка аналитики', 'data_tag.entry.updated': 'Изменена строка аналитики',
  'data_tag.entry.deleted': 'Удалена строка аналитики',
};
export const VIEW_LABELS: Record<string, string> = {
  overview: 'Обзор', admin: 'Администрирование', dev: 'Разработка', mail: 'Почта',
  task: 'Задачи', deal: 'Сделки', contract: 'Договоры', contact: 'Контакты', counterparty: 'Контрагенты',
  project: 'Проекты', calendar: 'Календарь', chronicle: 'Хроника', reports: 'Отчёты',
  settings: 'Настройки', channels: 'Каналы', finance: 'Финансы', trash: 'Корзина', assistant: 'Ассистент',
};
