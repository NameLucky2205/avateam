import { i18n, t } from '@/i18n';
/** События доступа администратора к чужой почте — журнал безопасности. */
export const MAILBOX_AUDIT_LABELS: Record<string,string> = {
  mailbox_mirror_sources: i18n('Просмотр подключённых ящиков'),
  mailbox_mirror_list: i18n('Просмотр списка своих подключений к ящикам'),
  mailbox_mirror_added: i18n('Подключён просмотр ящика'),
  mailbox_mirror_removed: i18n('Убран просмотр ящика'),
  mailbox_mirror_folder: i18n('Просмотр папки чужого ящика'),
  mailbox_mirror_search: i18n('Поиск в чужом ящике'),
  mailbox_mirror_opened: i18n('Открыто письмо в чужом ящике'),
  mailbox_mirror_attachment: i18n('Запрошено вложение из чужого ящика'),
  mailbox_mirror_read_marked: i18n('Изменена личная отметка прочтения в просмотре'),
};

export function mailboxAuditDetails(details: Record<string,unknown>): string {
  const parts: string[] = [];
  for (const [key,label] of [['viewerId',t('сотрудник')],['ownerId',t('владелец ящика')],['sourceId',t('ящик')],
    ['mirrorId',t('просмотр')],['messageId',t('письмо')],['attachmentId',t('вложение')]] as const) {
    const id = details[key];
    if (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) parts.push(`${label} #${id}`);
  }
  return parts.join(', ');
}
