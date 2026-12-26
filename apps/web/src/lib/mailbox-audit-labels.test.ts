import { describe,expect,it } from 'vitest';
import { mailboxAuditDetails,MAILBOX_AUDIT_LABELS } from './mailbox-audit-labels';

describe('журнал просмотра чужой почты',() => {
  it('объясняет, кто, чей ящик и какое письмо или вложение открывал',() => {
    expect(mailboxAuditDetails({ viewerId:11,ownerId:22,sourceId:71,mirrorId:4,messageId:51,attachmentId:8 }))
      .toBe('сотрудник #11, владелец ящика #22, ящик #71, просмотр #4, письмо #51, вложение #8');
  });
  it('не показывает случайно попавшие в details текст, адреса и поисковые запросы',() => {
    expect(mailboxAuditDetails({ viewerId:11,body:'secret',q:'private',email:'private@example.test',sourceId:'bad' }))
      .toBe('сотрудник #11');
  });
  it('поиск и чтение имеют разные понятные подписи',() => {
    expect(MAILBOX_AUDIT_LABELS.mailbox_mirror_search).toBe('Поиск в чужом ящике');
    expect(MAILBOX_AUDIT_LABELS.mailbox_mirror_opened).toBe('Открыто письмо в чужом ящике');
  });
});
