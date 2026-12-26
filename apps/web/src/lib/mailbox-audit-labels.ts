/** События доступа администратора к чужой почте — журнал безопасности. */
export const MAILBOX_AUDIT_LABELS: Record<string,string> = {
  mailbox_mirror_sources:'Просмотр подключённых ящиков',
  mailbox_mirror_list:'Просмотр списка своих подключений к ящикам',
  mailbox_mirror_added:'Подключён просмотр ящика',
  mailbox_mirror_removed:'Убран просмотр ящика',
  mailbox_mirror_folder:'Просмотр папки чужого ящика',
  mailbox_mirror_search:'Поиск в чужом ящике',
  mailbox_mirror_opened:'Открыто письмо в чужом ящике',
  mailbox_mirror_attachment:'Запрошено вложение из чужого ящика',
  mailbox_mirror_read_marked:'Изменена личная отметка прочтения в просмотре',
};

export function mailboxAuditDetails(details: Record<string,unknown>): string {
  const parts: string[] = [];
  for (const [key,label] of [['viewerId','сотрудник'],['ownerId','владелец ящика'],['sourceId','ящик'],
    ['mirrorId','просмотр'],['messageId','письмо'],['attachmentId','вложение']] as const) {
    const id = details[key];
    if (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) parts.push(`${label} #${id}`);
  }
  return parts.join(', ');
}
