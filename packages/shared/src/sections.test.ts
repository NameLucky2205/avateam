import { describe, expect, it } from 'vitest';
import { sectionOfApiPath } from './sections';

describe('раздел «Каналы» закрывает и ботов', () => {
  it('маршруты ботов принадлежат «Каналам»: закрытый раздел не управляется прямыми запросами', () => {
    expect(sectionOfApiPath('/channel-bots')).toBe('channels');
    expect(sectionOfApiPath('/channel-bots/5/connect')).toBe('channels');
    expect(sectionOfApiPath('/channels/status')).toBe('channels');
  });

  it('ответ клиенту из карточки — маршрут записи, а не раздела', () => {
    expect(sectionOfApiPath('/records/5/client-reply')).toBeNull();
  });

  it('разделы «Документооборот» и «Разработка» закрывают все свои маршруты', () => {
    expect(sectionOfApiPath('/contracts')).toBe('documents');
    expect(sectionOfApiPath('/contracts/12')).toBe('documents');
    expect(sectionOfApiPath('/document-templates')).toBe('documents');
    expect(sectionOfApiPath('/document-templates/3')).toBe('documents');
    expect(sectionOfApiPath('/wiki')).toBe('dev');
    expect(sectionOfApiPath('/wiki/pages')).toBe('dev');
    expect(sectionOfApiPath('/wiki-files/abc')).toBe('dev');
    expect(sectionOfApiPath('/projects/analytics')).toBe('dev');
  });
});
