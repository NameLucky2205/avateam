import { describe, expect, it } from 'vitest';
import { buildZip } from './zip-write.js';
import { previewOffice } from './attachment-preview.js';

const zip = (parts: Record<string, string>) => buildZip(Object.entries(parts).map(([name, text]) => ({
  name, data: Buffer.from(text),
})));
const word = (text: string) => zip({ 'word/document.xml': text });
const book = (rows: string, extra: Record<string, string> = {}) => zip({
  'xl/workbook.xml': '<workbook><sheets><sheet name="Скрытый" state="hidden" id="1"/><sheet name="Смета" id="2"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="2" Target="worksheets/sheet2.xml"/></Relationships>',
  'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row><c><v>Скрыто</v></c></row></sheetData></worksheet>',
  'xl/worksheets/sheet2.xml': '<worksheet><sheetData>' + rows + '</sheetData></worksheet>',
  'xl/sharedStrings.xml': '<sst><si><r><t>Наиме</t></r><r><t>нование</t></r></si></sst>',
  ...extra,
});

describe('ограниченный просмотр файлов Office', () => {
  it('не показывает скрытую колонку и не сдвигает третью ячейку на её место', () => {
    const file = book('', {
      'xl/worksheets/sheet2.xml': '<worksheet><cols><col min="2" max="2" hidden="1"/></cols>'
        + '<sheetData><row><c r="A1"><v>1</v></c><c r="B1"><v>Скрыто</v></c><c><v>3</v></c></row></sheetData></worksheet>',
    });
    const output = previewOffice(file, 'книга.xlsx', null);
    if (output.kind !== 'xlsx') throw new Error('Нет листа');
    expect(output.rows[0]!.cells).toEqual(['1', '', '3']);
  });

  it('читает текст Word, оставляет экранированные символы текстом и пропускает поля и удаления', () => {
    const doc = word('<w:document xmlns:w="urn:word"><w:p><w:r><w:t>Договор &amp; &lt;b&gt;</w:t></w:r></w:p>'
      + '<w:del><w:t>удалено</w:t></w:del><w:instrText>команда</w:instrText><w:p><w:t>Сумма</w:t></w:p></w:document>');
    expect(previewOffice(doc, 'договор.docx', null)).toEqual({ kind: 'docx', text: 'Договор & <b>\nСумма', truncated: false });
  });

  it('показывает первый видимый лист, пропускает скрытые строки и берёт сохранённое значение формулы', () => {
    const xlsx = book('<row hidden="1"><c><v>Секрет</v></c></row><row r="7"><c r="A7" t="s"><v>0</v></c>'
      + '<c r="C7" t="inlineStr"><is><t>Строка</t></is></c><c r="D7"><f>SUM(1,2)</f><v>3</v></c></row>');
    expect(previewOffice(xlsx, 'файл.XLSX', null)).toEqual({
      kind: 'xlsx', sheet: 'Смета', rows: [{ number: 7, cells: ['Наименование', '', 'Строка', '3'] }], truncated: false,
    });
  });

  it('ограничивает число строк, ширину, размер ячейки и показывает усечение', () => {
    const xlsx = book('<row><c><v>' + 'а'.repeat(650) + '</v></c><c r="XFD1"><v>Итог</v></c></row>' + '<row/>'.repeat(101));
    const result = previewOffice(xlsx, 'test.xlsx', null);
    expect(result.kind).toBe('xlsx');
    if (result.kind !== 'xlsx') throw new Error('Нет листа');
    expect(result.truncated).toBe(true);
    expect(result.rows).toHaveLength(100);
    expect(result.rows[0]!.cells).toEqual(['а'.repeat(512)]);
  });

  it.each([
    [Buffer.from('повреждено'), 'doc.docx'],
    [word('<!DOCTYPE doc><doc/>'), 'doc.docx'],
    [word('<p>'.repeat(70) + '</p>'.repeat(70)), 'doc.docx'],
    [zip({ 'word/document.xml': '<doc/>', 'word/vbaProject.bin': 'macro' }), 'doc.docx'],
    [book('', { 'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="2" TargetMode="External" Target="worksheets/sheet2.xml"/></Relationships>' }), 'test.xlsx'],
    [book('', { 'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="2" Target="../other.xml"/></Relationships>' }), 'test.xlsx'],
    [word('<doc>' + 'а'.repeat(120_000) + '</doc>'), 'doc.docx'],
  ] as const)('отказывает при неподдерживаемом или опасном содержимом %#', (data, name) => {
    expect(() => previewOffice(data, name, null)).toThrow();
  });

  it('проверяет реальный размер до распаковки архива', () => {
    expect(() => previewOffice(Buffer.alloc(8 * 1024 * 1024 + 1), 'test.docx', null)).toThrow('слишком большой');
  });
});
