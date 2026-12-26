import { deflateRawSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';

/**
 * Разбор DOCX из загружаемых файлов.
 *
 * Было: document.xml распаковывался inflateRawSync без предела — архив с ложным
 * размером в каталоге (zip-бомба: мегабайты нулей, сжатые в килобайты)
 * распаковывался целиком в память процесса API. И в текст попадали коды полей
 * (w:instrText) и удалённый в рецензировании текст (w:delText) — разбор дат и
 * предмета договора видел то, чего в документе нет.
 *
 * Стало: распаковка ограничена (DOCX_INFLATE_LIMIT на все части документа
 * вместе), превышение — отказ; служебный и удалённый текст в разбор не идёт.
 */
const inflateLimits = vi.hoisted(() => [] as Array<number | undefined>);
vi.mock('node:zlib', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:zlib')>();
  return {
    ...actual,
    inflateRawSync: vi.fn((buf: Buffer, opts?: { maxOutputLength?: number }) => {
      inflateLimits.push(opts?.maxOutputLength);
      return actual.inflateRawSync(buf, opts);
    }),
  };
});

const { DOCX_INFLATE_LIMIT, textFromDocx, extractText } = await import('./extract-text.js');

/** Минимальный zip с одной сжатой записью; declaredSize — что записать в каталог (можно соврать). */
function zipOf(name: string, content: Buffer, declaredSize = content.length): Buffer {
  const data = deflateRawSync(content);
  const nameBuf = Buffer.from(name, 'utf8');
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8);
  local.writeUInt32LE(data.length, 18); local.writeUInt32LE(declaredSize, 22); local.writeUInt16LE(nameBuf.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
  central.writeUInt16LE(8, 10); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(declaredSize, 24);
  central.writeUInt16LE(nameBuf.length, 28); central.writeUInt32LE(0, 42);
  const centralStart = local.length + nameBuf.length + data.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(central.length + nameBuf.length, 12); eocd.writeUInt32LE(centralStart, 16);
  return Buffer.concat([local, nameBuf, data, central, nameBuf, eocd]);
}

const docXml = (body: string): Buffer =>
  Buffer.from(`<?xml version="1.0"?><w:document><w:body>${body}</w:body></w:document>`, 'utf8');

describe('DOCX: предел распаковки', () => {
  it('бомба с ложным размером в каталоге — отказ, распаковка упирается в предел', () => {
    inflateLimits.length = 0;
    // 64 МБ нулей сжимаются в десятки килобайт; каталог врёт, что внутри 1 КБ.
    const bomb = zipOf('word/document.xml', Buffer.alloc(DOCX_INFLATE_LIMIT + 4 * 1024 * 1024), 1024);
    expect(bomb.length).toBeLessThan(1024 * 1024);
    expect(() => textFromDocx(bomb)).toThrow('слишком велик');
    // Распаковщик получил предел — больше него в память не выйдет.
    expect(inflateLimits).toEqual([DOCX_INFLATE_LIMIT]);
  });

  it('extractText на бомбе отвечает пустым текстом, а не падением переноса', async () => {
    const bomb = zipOf('word/document.xml', Buffer.alloc(DOCX_INFLATE_LIMIT + 1), 1024);
    await expect(extractText('договор.docx', bomb)).resolves.toBe('');
  });

  it('обычный документ разбирается как раньше', () => {
    const doc = zipOf('word/document.xml', docXml('<w:p><w:r><w:t>Договор поставки № 7</w:t></w:r></w:p>'));
    expect(textFromDocx(doc).trim()).toBe('Договор поставки № 7');
  });
});

describe('DOCX: в текст идёт только видимое', () => {
  it('коды полей и удалённый в рецензировании текст не попадают в разбор', () => {
    const doc = zipOf('word/document.xml', docXml(
      '<w:p><w:r><w:t>Срок действия до 31.12.2026</w:t></w:r>'
      + '<w:r><w:instrText xml:space="preserve"> HYPERLINK "http://evil.example" \\o "01.01.2030" </w:instrText></w:r>'
      + '<w:del w:id="1"><w:r><w:delText>до 01.01.2020</w:delText></w:r></w:del>'
      + '<w:del w:id="2"><w:r><w:delInstrText> DATE </w:delInstrText></w:r></w:del></w:p>',
    ));
    const text = textFromDocx(doc);
    expect(text).toContain('Срок действия до 31.12.2026');
    expect(text).not.toContain('HYPERLINK');
    expect(text).not.toContain('2030');
    expect(text).not.toContain('2020');
    expect(text).not.toContain('DATE');
  });
});
