import { describe, test, expect } from 'vitest';
import { attachmentOrigin, canManageAttachment, findSameName } from './attachment-rules';

describe('canManageAttachment (жучок №175)', () => {
  const mine = { source: 'upload', uploadedBy: 7 };

  test('своё загруженное — можно', () => {
    expect(canManageAttachment(mine, { id: 7, role: 'member' })).toBe(true);
  });

  test('чужое загруженное — только владельцу и администратору', () => {
    expect(canManageAttachment(mine, { id: 8, role: 'member' })).toBe(false);
    expect(canManageAttachment(mine, { id: 8, role: 'admin' })).toBe(true);
  });

  test('вложение письма или Planfix из карточки не правится никем', () => {
    expect(canManageAttachment({ source: 'email', uploadedBy: null }, { id: 1, role: 'owner' })).toBe(false);
    expect(canManageAttachment({ source: 'planfix', uploadedBy: null }, { id: 1, role: 'admin' })).toBe(false);
  });

  test('загрузка до появления автора (uploadedBy пуст) — только администратору', () => {
    expect(canManageAttachment({ source: 'upload', uploadedBy: null }, { id: 7, role: 'member' })).toBe(false);
  });
});

describe('findSameName (жучок №177)', () => {
  const files = [{ id: 1, filename: 'QA-TEST_текст.txt' }, { id: 2, filename: 'акт.pdf' }];

  test('то же имя без учёта регистра и пробелов по краям — повтор', () => {
    expect(findSameName(files, ' qa-test_ТЕКСТ.txt ')?.id).toBe(1);
  });

  test('другое имя — не повтор', () => {
    expect(findSameName(files, 'акт (2).pdf')).toBeNull();
  });
});

describe('attachmentOrigin', () => {
  test('загрузивший по имени, иначе источник', () => {
    expect(attachmentOrigin({ source: 'upload', uploadedByName: 'Виктор' })).toBe('приложил Виктор');
    expect(attachmentOrigin({ source: 'email', uploadedByName: null })).toBe('из письма');
    expect(attachmentOrigin({ source: null, uploadedByName: null })).toBe('');
  });
});
