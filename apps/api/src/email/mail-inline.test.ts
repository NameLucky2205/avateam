import { describe, it, expect } from 'vitest';
import { markInline, type MailAttachment } from './model.js';

const att = (id: number, contentId: string | null): MailAttachment => ({
  id, filename: `f${id}`, mimeType: 'image/png', size: 10, contentId, inline: false,
});

// Аудит почты 16.10.2026, L3: логотип из подписи (cid-картинка) значился в
// списке вложений как приложенный файл.
describe('markInline', () => {
  it('картинка, на которую ссылается текст, — встроенная', () => {
    const out = markInline([att(1, 'Logo@Sig'), att(2, null)], '<img src="cid:logo@sig">');
    expect(out.map((a) => a.inline)).toEqual([true, false]);
  });

  it('картинка с Content-ID без ссылки из текста остаётся в списке вложений', () => {
    expect(markInline([att(1, 'scan@x')], '<p>без картинок</p>')[0]?.inline).toBe(false);
  });
});
