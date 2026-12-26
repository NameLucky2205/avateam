import { describe, it, expect } from 'vitest';
import { isInternalFileHref, fileNameFromDisposition, fileNameFromLabel } from './page-files';

const SHA = 'a'.repeat(64);

describe('isInternalFileHref', () => {
  it('вложение статьи вики и вложение записи — свои', () => {
    expect(isInternalFileHref(`/api/wiki-files/${SHA}`)).toBe(true);
    expect(isInternalFileHref('/api/attachments/42/download')).toBe(true);
  });

  it('внешняя ссылка перехватываться не должна — её открывает браузер', () => {
    expect(isInternalFileHref('https://example.com/файл.pdf')).toBe(false);
    expect(isInternalFileHref('#заголовок')).toBe(false);
    expect(isInternalFileHref('mailto:a@b.c')).toBe(false);
  });

  it('похожие, но чужие адреса не проходят', () => {
    expect(isInternalFileHref('https://зло.ру/api/wiki-files/' + SHA)).toBe(false);
    expect(isInternalFileHref('/api/wiki-files/../../etc/passwd')).toBe(false);
    expect(isInternalFileHref('/api/wiki-files/короткий')).toBe(false);
    expect(isInternalFileHref(null)).toBe(false);
  });
});

describe('fileNameFromDisposition', () => {
  it('кириллица из RFC 5987 разбирается', () => {
    expect(fileNameFromDisposition("attachment; filename*=UTF-8''%D0%A2%D0%97.pdf")).toBe('ТЗ.pdf');
  });

  it('простая форма тоже понимается', () => {
    expect(fileNameFromDisposition('attachment; filename="plan.pdf"')).toBe('plan.pdf');
  });

  it('битая кодировка не роняет скачивание', () => {
    expect(fileNameFromDisposition("attachment; filename*=UTF-8''%E0%A4%A")).toBe('');
    expect(fileNameFromDisposition(null)).toBe('');
  });
});

describe('fileNameFromLabel', () => {
  it('скрепка и размер в подписи — оформление, в имя файла не идут', () => {
    expect(fileNameFromLabel('📎 Техническое задание (1).pdf')).toBe('Техническое задание (1).pdf');
    expect(fileNameFromLabel('📎 Жизненный цикл ПО.pdf (1 МБ)')).toBe('Жизненный цикл ПО.pdf');
  });

  it('пустая подпись остаётся пустой — имя возьмут с сервера', () => {
    expect(fileNameFromLabel('')).toBe('');
    expect(fileNameFromLabel(undefined)).toBe('');
  });
});
