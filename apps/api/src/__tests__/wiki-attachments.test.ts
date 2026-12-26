import { describe, it, expect } from 'vitest';
import { attachmentMime, safeAttachmentName } from '../files/wiki-attachments.js';

// Вложение статьи вики отдаётся только как загрузка, поэтому тип нужен не для
// показа, а для того, чтобы файл открылся нужной программой. Опасные форматы в
// перечень не входят: незнакомое уезжает потоком байтов.
describe('attachmentMime', () => {
  it('знакомые форматы документов получают свой тип', () => {
    expect(attachmentMime('договор.pdf')).toBe('application/pdf');
    expect(attachmentMime('КП.docx'))
      .toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    expect(attachmentMime('шрифты.zip')).toBe('application/zip');
  });

  it('регистр расширения не важен', () => {
    expect(attachmentMime('ТЗ.PDF')).toBe('application/pdf');
  });

  it('html и svg своего типа не получают — иначе браузер их покажет', () => {
    expect(attachmentMime('страница.html')).toBe('application/octet-stream');
    expect(attachmentMime('схема.svg')).toBe('application/octet-stream');
  });

  it('без расширения и с неизвестным — поток байтов', () => {
    expect(attachmentMime('keystore')).toBe('application/octet-stream');
    expect(attachmentMime('ключ.p8')).toBe('application/octet-stream');
  });
});

describe('safeAttachmentName', () => {
  it('путь в имени не выводит из каталога', () => {
    expect(safeAttachmentName('../../etc/passwd')).toBe('.. .. etc passwd');
  });

  it('кавычки и управляющие символы убираются — они ломают заголовок ответа', () => {
    expect(safeAttachmentName('от"чёт\r\n.pdf')).toBe('отчёт.pdf');
  });

  it('пустое имя заменяется, файл без имени не скачать', () => {
    expect(safeAttachmentName(undefined)).toBe('файл');
    expect(safeAttachmentName('   ')).toBe('файл');
  });
});
