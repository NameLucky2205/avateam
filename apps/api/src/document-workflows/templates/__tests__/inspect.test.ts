import { describe, expect, it } from 'vitest';
import { detectFormat, inspectDocx } from '../docx/inspect.js';
import { DocxError, inflateEntry, readZipEntries } from '../docx/zip.js';
import { buildDocx, minimalDocxParts, rawZip, rezip } from './docx-fixtures.js';

/**
 * Файлы приходят от людей, проверяемые экземпляры — от клиентов. Каждый
 * вредный архив здесь собран руками и должен быть отклонён ДО того, как его
 * распакует библиотека, — понятным сообщением, а не падением процесса.
 */
function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    if (e instanceof DocxError) return e.code;
    throw e;
  }
  return 'ok';
}

describe('проверка .docx: нормальные документы', () => {
  it('документ из Word принимается: находим основной текст и колонтитулы', async () => {
    const buf = await buildDocx({ body: ['Договор'], header: ['Шапка'], footer: ['Подвал'] });
    const result = inspectDocx(buf, 'template');
    expect(result.mainPart).toBe('word/document.xml');
    expect(result.headerParts.length).toBe(1);
    expect(result.footerParts.length).toBe(1);
    expect(result.macros).toBe(false);
    expect(result.externalTargets).toEqual([]);
  });

  it('гиперссылки на сайт и почту внешними связями не считаются', async () => {
    const buf = rezip(await buildDocx({ body: ['Текст'] }), (parts) => {
      parts.set('word/_rels/document.xml.rels', Buffer.from('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + '<Relationship Id="rId99" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.ru" TargetMode="External"/>'
        + '<Relationship Id="rId98" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="mailto:info@example.ru" TargetMode="External"/>'
        + '</Relationships>'));
    });
    expect(inspectDocx(buf, 'template').externalTargets).toEqual([]);
  });
});

describe('проверка .docx: чужие форматы отвечают подсказкой', () => {
  it('.doc и документ под паролем узнаются по сигнатуре OLE', () => {
    const ole = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(512)]);
    expect(detectFormat(ole)).toBe('ole');
    expect(codeOf(() => inspectDocx(ole, 'check'))).toBe('ole');
    try { inspectDocx(ole, 'check'); } catch (e) { expect((e as Error).message).toContain('.doc или документ под паролем'); }
  });

  it('PDF, RTF, ODT и просто мусор', () => {
    expect(codeOf(() => inspectDocx(Buffer.from('%PDF-1.7\n...'), 'template'))).toBe('pdf');
    expect(codeOf(() => inspectDocx(Buffer.from('{\\rtf1\\ansi текст}'), 'template'))).toBe('rtf');
    expect(codeOf(() => inspectDocx(Buffer.from('просто текст'), 'template'))).toBe('not_zip');
    const odt = rawZip([{ name: 'mimetype', data: Buffer.from('application/vnd.oasis.opendocument.text'), method: 0 },
      { name: 'content.xml', data: Buffer.from('<x/>') }]);
    expect(codeOf(() => inspectDocx(odt, 'check'))).toBe('odt');
  });

  it('архив без документа Word — «нет основного текста»', () => {
    expect(codeOf(() => inspectDocx(rawZip([{ name: 'a.txt', data: Buffer.from('x') }]), 'check'))).toBe('no_document');
  });

  it('шаблон больше 10 МБ не принимается, проверяемый — до 50 МБ', async () => {
    const big = Buffer.concat([await buildDocx({ body: ['x'] }), Buffer.alloc(11 * 1024 * 1024)]);
    expect(codeOf(() => inspectDocx(big, 'template'))).toBe('too_big');
  });
});

describe('проверка .docx: вредные архивы', () => {
  it('зашифрованная запись', () => {
    const zip = rawZip(minimalDocxParts().map((e, i) => (i === 1 ? { ...e, flags: 0x801 } : e)));
    expect(codeOf(() => readZipEntries(zip))).toBe('encrypted');
  });

  it('ZIP64 — по локатору и по полю расширения', () => {
    expect(codeOf(() => readZipEntries(rawZip(minimalDocxParts(), { zip64Locator: true })))).toBe('zip64');
    const extra = Buffer.alloc(20);
    extra.writeUInt16LE(0x0001, 0);
    extra.writeUInt16LE(16, 2);
    expect(codeOf(() => readZipEntries(rawZip([{ name: 'a.xml', data: Buffer.from('x'), extra }])))).toBe('zip64');
  });

  it('больше 1000 частей', () => {
    const many = Array.from({ length: 1001 }, (_, i) => ({ name: `p/${i}.xml`, data: Buffer.from('x') }));
    expect(codeOf(() => readZipEntries(rawZip(many)))).toBe('too_many_entries');
  });

  it('повтор имени — в том числе отличающийся только регистром', () => {
    expect(codeOf(() => readZipEntries(rawZip([{ name: 'word/document.xml', data: Buffer.from('a') },
      { name: 'Word/Document.xml', data: Buffer.from('b') }])))).toBe('duplicate');
  });

  it('пути с «..», абсолютные, с обратным слешем и диском', () => {
    for (const name of ['../evil.xml', '/etc/passwd', 'word\\document.xml', 'C:/x.xml', 'word/./a.xml']) {
      expect(codeOf(() => readZipEntries(rawZip([{ name, data: Buffer.from('x') }])))).toBe('bad_path');
    }
  });

  it('заявлено больше 60 МБ в распакованном виде', () => {
    const zip = rawZip([{ name: 'a.bin', data: Buffer.from('x'), method: 0, declaredSize: 1 }, {
      name: 'b.bin', data: Buffer.alloc(10), declaredSize: 61 * 1024 * 1024,
    }]);
    expect(['too_large_unpacked', 'ratio']).toContain(codeOf(() => readZipEntries(zip)));
  });

  it('степень сжатия больше 100 — бомба', () => {
    const zip = rawZip([{ name: 'bomb.xml', data: Buffer.alloc(5 * 1024 * 1024) }]);
    expect(codeOf(() => readZipEntries(zip))).toBe('ratio');
  });

  it('запись, распаковывающаяся больше заявленного, не распаковывается целиком', () => {
    const zip = rawZip([{ name: 'liar.xml', data: Buffer.alloc(50_000, 0x41), declaredSize: 100 }]);
    const [entry] = readZipEntries(zip);
    expect(codeOf(() => inflateEntry(zip, entry!))).toBe('damaged');
  });

  it('неподдерживаемое сжатие', () => {
    const zip = rawZip([{ name: 'a.xml', data: Buffer.from('x'), method: 0 }]);
    zip.writeUInt16LE(14, zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 10);
    expect(codeOf(() => readZipEntries(zip))).toBe('method');
  });

  it('имя в локальном заголовке расходится с каталогом', () => {
    const zip = rawZip([{ name: 'word/document.xml', localName: 'word/evil.xml', data: Buffer.from('x') }]);
    expect(codeOf(() => readZipEntries(zip))).toBe('damaged');
  });

  it('перекрывающиеся записи', () => {
    const zip = rawZip([{ name: 'a.xml', data: Buffer.from('aaaa') }, { name: 'a.xml.copy', data: Buffer.from('bbbb') }],
      { overlapSecond: true });
    expect(codeOf(() => readZipEntries(zip))).toBe('damaged');
  });

  it('обрезанный файл', async () => {
    const buf = await buildDocx({ body: ['Договор'] });
    expect(codeOf(() => inspectDocx(buf.subarray(0, buf.length - 30), 'check'))).not.toBe('ok');
  });
});

describe('проверка .docx: содержимое', () => {
  it('DOCTYPE и ENTITY отклоняются и в шаблоне, и в проверяемом', async () => {
    const evil = '<?xml version="1.0"?><!DOCTYPE lol [<!ENTITY lol "lol">]>'
      + '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body/></w:document>';
    const buf = rezip(await buildDocx({ body: ['x'] }), (parts) => parts.set('word/document.xml', Buffer.from(evil)));
    expect(codeOf(() => inspectDocx(buf, 'template'))).toBe('doctype');
  });

  it('DOCTYPE в любой XML-части шаблона — тоже отказ', async () => {
    const buf = rezip(await buildDocx({ body: ['x'] }), (parts) =>
      parts.set('word/custom.xml', Buffer.from('<!DOCTYPE x [<!ENTITY a SYSTEM "file:///etc/passwd">]><x>&a;</x>')));
    expect(codeOf(() => inspectDocx(buf, 'template'))).toBe('doctype');
  });

  it('макросы: шаблон не принимается, проверяемый — помечается', async () => {
    const buf = rezip(await buildDocx({ body: ['x'] }), (parts) => parts.set('word/vbaProject.bin', Buffer.from('VBA')));
    expect(codeOf(() => inspectDocx(buf, 'template'))).toBe('macros');
    expect(inspectDocx(buf, 'check').macros).toBe(true);
  });

  it('внешняя связь (attachedTemplate): шаблон не принимается, проверяемый — помечается', async () => {
    const rels = '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/attachedTemplate"'
      + ' Target="http://evil.example/t.dotm" TargetMode="External"/></Relationships>';
    const buf = rezip(await buildDocx({ body: ['x'] }), (parts) => parts.set('word/_rels/settings.xml.rels', Buffer.from(rels)));
    expect(codeOf(() => inspectDocx(buf, 'template'))).toBe('external');
    expect(inspectDocx(buf, 'check').externalTargets).toEqual(['attachedTemplate: http://evil.example/t.dotm']);
  });

  it('UTF-16 в части — повреждённый файл, а не непонятная ошибка', async () => {
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('<x/>', 'utf16le')]);
    const buf = rezip(await buildDocx({ body: ['x'] }), (parts) => parts.set('word/document.xml', utf16));
    expect(codeOf(() => inspectDocx(buf, 'template'))).toBe('damaged');
  });
});
