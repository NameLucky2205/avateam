import { describe, expect, it } from 'vitest';
import { attachmentReadSql, canReadAttachment } from './attachment-visibility.js';
describe('видимость вложений комментария', () => {
  it('клиент не видит скрытый файл даже своей доступной записи', () => {
    expect(canReadAttachment({ isHidden: true }, { userId: 2, isStaff: false })).toBe(false);
    expect(canReadAttachment({ isHidden: false }, { userId: 2, isStaff: false })).toBe(true);
  });
  it('сотруднику доступны внутренние файлы, но чужой черновик не раскрывается', () => {
    expect(canReadAttachment({ isHidden: true, isDraft: false }, { userId: 2, isStaff: true })).toBe(true);
    expect(canReadAttachment({ isHidden: true, isDraft: true, uploadedBy: 1 }, { userId: 2, isStaff: true })).toBe(false);
    expect(canReadAttachment({ isHidden: true, isDraft: true, uploadedBy: 2 }, { userId: 2, isStaff: true })).toBe(true);
  });
  it('неизвестная принадлежность к сотрудникам не даёт доступа к внутреннему файлу', () => {
    expect(canReadAttachment({ isHidden: true }, { userId: 2 })).toBe(false);
  });
  it('загрузивший клиент может просмотреть свой черновик до отправки', () => {
    expect(canReadAttachment({ isHidden: true, isDraft: true, uploadedBy: 2 }, { userId: 2, isStaff: false })).toBe(true);
    expect(canReadAttachment({ isHidden: true, isDraft: true, uploadedBy: 1 }, { userId: 2, isStaff: false })).toBe(false);
  });
  it('SQL привязывает текущего пользователя и признак сотрудника параметрами', () => {
    const params: unknown[] = [7];
    const sql = attachmentReadSql({ userId: 12, isStaff: false }, params);
    expect(params).toEqual([7, 12, false]);
    expect(sql).toContain('a.uploaded_by=$2');
    expect(sql).toContain('a.is_hidden OR $3::boolean');
  });
  it('в режиме includeDrafts: false исключает даже собственные неотправленные черновики', () => {
    expect(canReadAttachment({ isHidden: true, isDraft: true, uploadedBy: 2 }, { userId: 2, isStaff: true }, { includeDrafts: false })).toBe(false);
    expect(canReadAttachment({ isHidden: true, isDraft: false, uploadedBy: 2 }, { userId: 2, isStaff: true }, { includeDrafts: false })).toBe(true);
    expect(canReadAttachment({ isHidden: false, isDraft: false, uploadedBy: 1 }, { userId: 2, isStaff: false }, { includeDrafts: false })).toBe(true);

    const params: unknown[] = [10];
    const sql = attachmentReadSql({ userId: 12, isStaff: true }, params, 'a', { includeDrafts: false });
    expect(params).toEqual([10, true]);
    expect(sql).toContain('NOT a.is_draft');
    expect(sql).not.toContain('a.uploaded_by=');
  });
});
