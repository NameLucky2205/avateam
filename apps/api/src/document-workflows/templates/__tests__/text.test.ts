import { describe, expect, it } from 'vitest';
import { fillTemplate } from '../docx/fill.js';
import { docxContent } from '../docx/text.js';
import { DocxError } from '../docx/zip.js';
import { buildDocx, minimalDocxParts, rawZip, rezip } from './docx-fixtures.js';

/**
 * Текст для сверки извлекается одинаково для шаблона и для экземпляра клиента.
 * Всё, что Word хранит «рядом» с текстом — коды полей, удалённое рецензентом,
 * дубли надписей для старых версий, — в текст попадать не должно, иначе
 * сверка покажет отличия, которых человек в документе не видит.
 */
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
  + ' xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"';
const docXml = (body: string) => `<?xml version="1.0"?><w:document ${W}><w:body>${body}</w:body></w:document>`;
const fromXml = (body: string) => rawZip(minimalDocxParts(docXml(body)));
const texts = (buf: Buffer) => docxContent(buf).blocks.map((b) => b.text);

describe('текст .docx для сверки', () => {
  it('абзацы тела, ячейки таблиц и колонтитулы — раздельно и по порядку', async () => {
    const buf = await buildDocx({
      body: ['1. Предмет договора', 'Исполнитель обязуется'],
      table: [[['Заказчик', 'ИНН 7701234567'], ['Исполнитель']]],
      header: ['Договор № 15'],
      footer: ['Страница'],
    });
    const blocks = docxContent(buf).blocks;
    expect(blocks.map((b) => [b.part, b.kind, b.text])).toEqual([
      ['body', 'paragraph', '1. Предмет договора'],
      ['body', 'paragraph', 'Исполнитель обязуется'],
      ['body', 'cell', 'Заказчик\nИНН 7701234567'],
      ['body', 'cell', 'Исполнитель'],
      ['header', 'paragraph', 'Договор № 15'],
      ['footer', 'paragraph', 'Страница'],
    ]);
  });

  it('куски текста одного абзаца склеиваются, табуляция и перенос сохраняются', () => {
    const buf = fromXml('<w:p><w:r><w:t>До</w:t></w:r><w:r><w:t xml:space="preserve">говор </w:t><w:tab/>'
      + '<w:t>№</w:t><w:br/><w:t>5</w:t></w:r></w:p>');
    expect(texts(buf)).toEqual(['Договор \t№\n5']);
  });

  it('код поля не попадает в текст, а его результат — попадает', () => {
    const buf = fromXml('<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE \\* MERGEFORMAT </w:instrText></w:r>'
      + '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>3</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>');
    expect(texts(buf)).toEqual(['3']);
  });

  it('удалённое рецензентом — не в тексте, но в списке правок с автором и датой', () => {
    const buf = fromXml('<w:p><w:r><w:t xml:space="preserve">Срок </w:t></w:r>'
      + '<w:del w:id="1" w:author="Юрист клиента" w:date="2026-10-10T10:00:00Z"><w:r><w:delText>10</w:delText></w:r></w:del>'
      + '<w:ins w:id="2" w:author="Юрист клиента" w:date="2026-10-10T10:00:00Z"><w:r><w:t>30</w:t></w:r></w:ins>'
      + '<w:r><w:t xml:space="preserve"> дней</w:t></w:r></w:p>');
    const content = docxContent(buf);
    expect(content.blocks.map((b) => b.text)).toEqual(['Срок 30 дней']);
    expect(content.changes).toEqual([
      { kind: 'delete', author: 'Юрист клиента', date: '2026-10-10T10:00:00Z', text: '10' },
      { kind: 'insert', author: 'Юрист клиента', date: '2026-10-10T10:00:00Z', text: '30' },
    ]);
  });

  it('надпись берётся один раз, хотя Word хранит её в двух вариантах', () => {
    const box = '<w:txbxContent><w:p><w:r><w:t>М.П.</w:t></w:r></w:p></w:txbxContent>';
    const buf = fromXml(`<w:p><w:r><w:t>Подпись</w:t></w:r><w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing>${box}</w:drawing></mc:Choice>`
      + `<mc:Fallback><w:pict>${box}</w:pict></mc:Fallback></mc:AlternateContent></w:r></w:p>`);
    expect(texts(buf)).toEqual(['Подпись', 'М.П.']);
  });

  it('пустые абзацы и элементы управления содержимым', () => {
    const buf = fromXml('<w:p/><w:p><w:r><w:t>   </w:t></w:r></w:p><w:sdt><w:sdtContent><w:p><w:r><w:t>Поле формы</w:t></w:r></w:p></w:sdtContent></w:sdt>');
    expect(texts(buf)).toEqual(['Поле формы']);
  });

  it('комментарии рецензента извлекаются отдельно', async () => {
    const buf = rezip(await buildDocx({ body: ['Текст'] }), (parts) => {
      parts.set('word/comments.xml', Buffer.from(`<?xml version="1.0"?><w:comments ${W}><w:comment w:id="0" w:author="Иванов" w:date="2026-10-11T09:00:00Z">`
        + '<w:p><w:r><w:t>Почему 10 дней?</w:t></w:r></w:p></w:comment></w:comments>'));
      const ct = parts.get('[Content_Types].xml')!.toString('utf8').replace('</Types>',
        '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/></Types>');
      parts.set('[Content_Types].xml', Buffer.from(ct));
    });
    expect(docxContent(buf).comments).toEqual([{ author: 'Иванов', date: '2026-10-11T09:00:00Z', text: 'Почему 10 дней?' }]);
  });

  it('спецсимволы в заполненном договоре читаются ровно тем же текстом', async () => {
    const template = await buildDocx({ body: ['Заказчик: {{party.name}}'] });
    const filled = fillTemplate(template, new Map([['party.name', 'ООО "Ромашка" & <Ко>']]));
    expect(texts(filled)).toEqual(['Заказчик: ООО "Ромашка" & <Ко>']);
  });

  it('DOCTYPE в экземпляре клиента — отказ разбирать', () => {
    const evil = `<?xml version="1.0"?><!DOCTYPE d [<!ENTITY x "x">]><w:document ${W}><w:body/></w:document>`;
    expect(() => docxContent(rawZip(minimalDocxParts(evil)))).toThrow(DocxError);
  });

  it('битый XML — понятный отказ, а не текст парсера', () => {
    expect(() => docxContent(fromXml('<w:p><w:r><w:t>не закрыт'))).toThrow(DocxError);
  });

  /**
   * Жучок №223: сверка не видела текст сносок — условие, переписанное клиентом
   * в сноске, проходило как «соответствует». Сноски и концевые сноски — свои
   * части, служебные разделители Word текста не дают.
   */
  it('сноски и концевые сноски — отдельными частями, без разделителей Word', async () => {
    const buf = await buildDocx({
      body: ['1. Предмет договора', 'Исполнитель обязуется'],
      footnotes: ['Срок оплаты — 5 рабочих дней', ['Пени ', { text: '0,1 %', bold: true }, ' в день']],
      endnotes: ['Приложение 1 — спецификация'],
    });
    expect(docxContent(buf).blocks.map((b) => [b.part, b.text.trim()])).toEqual([
      ['body', '1. Предмет договора'],
      ['body', 'Исполнитель обязуется'],
      ['footnote', 'Срок оплаты — 5 рабочих дней'],
      ['footnote', 'Пени 0,1 % в день'],
      ['endnote', 'Приложение 1 — спецификация'],
    ]);
  });

  it('правка рецензирования в сноске попадает в общий список правок', async () => {
    const base = await buildDocx({ body: ['Договор'], footnotes: ['Срок оплаты — 5 дней'] });
    const buf = rezip(base, (parts) => {
      const xml = parts.get('word/footnotes.xml')!.toString('utf8');
      parts.set('word/footnotes.xml', Buffer.from(xml.replace('</w:footnote></w:footnotes>',
        '<w:p><w:del w:author="Клиент" w:date="2026-10-19T10:00:00Z"><w:r><w:delText>без пени</w:delText></w:r></w:del></w:p></w:footnote></w:footnotes>')));
    });
    expect(docxContent(buf).changes).toEqual([{ kind: 'delete', author: 'Клиент', date: '2026-10-19T10:00:00Z', text: 'без пени' }]);
  });
});
