// Своё вложение: кто вправе переименовать и удалить, какое имя допустимо
// (жучок №175). Без базы — проверяем правила, которыми живут маршруты.
import { describe, expect, it } from 'vitest';
import { canManageAttachment, cleanFilename } from '../files/record-attachments.js';

describe('права на вложение', () => {
  it('загрузивший правит своё, участник — не чужое, администратор — любое загруженное', () => {
    const att = { source: 'upload', uploadedBy: 7 };
    expect(canManageAttachment(att, { userId: 7, role: 'member' })).toBe(true);
    expect(canManageAttachment(att, { userId: 8, role: 'member' })).toBe(false);
    expect(canManageAttachment(att, { userId: 8, role: 'admin' })).toBe(true);
  });

  it('вложения писем и Planfix из карточки не правятся даже владельцем', () => {
    expect(canManageAttachment({ source: 'email', uploadedBy: null }, { userId: 1, role: 'owner' })).toBe(false);
    expect(canManageAttachment({ source: 'planfix', uploadedBy: null }, { userId: 1, role: 'owner' })).toBe(false);
  });
});

describe('имя файла', () => {
  it('извлекает безопасный basename без путей и управляющих символов, сохраняя .env, a..b.pdf и расширение длинных имён (#412)', () => {
    const cases: Array<[unknown, string]> = [
      ['../../etc/passwd', 'passwd'],
      ['../../etc/passwd.txt', 'passwd.txt'],
      ['a\\b.pdf', 'b.pdf'],
      ['..\\dir\\act\u0000\r\n.pdf', 'act.pdf'],
      ['акт\u0000.pdf', 'акт.pdf'],
      ['.../.hidden', '.hidden'],
      ['.env', '.env'],
      ['.gitignore', '.gitignore'],
      ['foo..bar..txt', 'foo..bar..txt'],
      ['Договор..финал.pdf', 'Договор..финал.pdf'],
      ['.', 'file'],
      ['..', 'file'],
      ['../../', 'file'],
      ['   ', 'file'],
      [null, 'file'],
    ];
    for (const [raw, expected] of cases) {
      const cleaned = cleanFilename(raw);
      expect(cleaned).toBe(expected);
      expect(cleaned).not.toContain('/');
      expect(cleaned).not.toContain('\\');
      expect(cleaned).not.toBe('.');
      expect(cleaned).not.toBe('..');
    }

    const longName = `${'x'.repeat(206)}.pdf`;
    expect(cleanFilename(longName)).toBe(`${'x'.repeat(196)}.pdf`);
  });
});
