import { describe, expect, it } from 'vitest';
import { cleanPdfLines, comparePdf, pdfText } from '../compare/pdf.js';
import { compareFile } from '../compare/file.js';
import type { ReferenceCandidate } from '../compare/types.js';
import type { TextBlock } from '../docx/text.js';
import { buildDocx } from './docx-fixtures.js';

/**
 * Клиент чаще присылает подписанный PDF, чем .docx. Абзацев в PDF нет —
 * только строки страниц с колонтитулами и номерами, — поэтому сверка идёт
 * потоком слов. Скан без текста сверить нельзя, и это говорится прямо.
 */
const b = (text: string): TextBlock => ({ part: 'body', kind: 'paragraph', text });
const TEMPLATE: ReferenceCandidate = {
  id: 'template:1', kind: 'template',
  blocks: [
    b('ДОГОВОР ОКАЗАНИЯ УСЛУГ № {{doc.number}}'),
    b('1.1. Исполнитель обязуется оказать услуги по сопровождению программ 1С, а Заказчик обязуется принять и оплатить их.'),
    b('2.1. Оплата производится в течение 10 рабочих дней с даты выставления счёта.'),
    b('2.2. Стороны признают юридическую силу документов, подписанных электронной подписью в системе электронного документооборота.'),
    b('Заказчик: {{party.name}}, ИНН {{party.inn}}'),
  ],
};

const pdfPages = (body: string[]) => [
  'ООО «Наша» — договор оказания услуг', ...body.slice(0, 3), 'стр. 1 из 2',
  'ООО «Наша» — договор оказания услуг', ...body.slice(3), 'Страница 2 из 2',
  'ООО «Наша» — договор оказания услуг', '- 3 -',
].join('\n');

const BODY = [
  'ДОГОВОР ОКАЗАНИЯ УСЛУГ № У-015/26',
  '1.1. Исполнитель обязуется оказать услуги по сопровож-',
  'дению программ 1С, а Заказчик обязуется принять и оплатить их.',
  '2.1. Оплата производится в течение 10 рабочих дней с даты выставления счёта.',
  '2.2. Стороны признают юридическую силу документов, подписанных электронной подписью в системе электронного документооборота.',
  'Заказчик: ООО «Ромашка», ИНН 7701234567',
];
const extractor = (text: string) => async () => text;

describe('текст PDF', () => {
  it('склеивает перенос по дефису, убирает номера страниц и колонтитулы', () => {
    const lines = cleanPdfLines(pdfPages(BODY));
    expect(lines).not.toContain('стр. 1 из 2');
    expect(lines).not.toContain('- 3 -');
    expect(lines.some((l) => l.includes('договор оказания услуг') && l.startsWith('ООО'))).toBe(false);
    expect(lines).toContain('1.1. Исполнитель обязуется оказать услуги по сопровождению программ 1С, а Заказчик обязуется принять и оплатить их.');
  });

  it('повторяющаяся строка, которая есть в эталоне, не выбрасывается', () => {
    const raw = ['Заказчик:', 'а', 'Заказчик:', 'б', 'Заказчик:'].join('\n');
    expect(cleanPdfLines(raw, (line) => line === 'Заказчик:').filter((l) => l === 'Заказчик:').length).toBe(3);
  });

  it('скан без текста, пароль и повреждение — разные причины', async () => {
    expect(await pdfText(Buffer.from('%PDF'), extractor('  '))).toBe('scan');
    const password = async () => { throw Object.assign(new Error('pw'), { name: 'PasswordException' }); };
    expect(await pdfText(Buffer.from('%PDF'), password)).toBe('password');
    expect(await pdfText(Buffer.from('%PDF'), async () => { throw new Error('bad'); })).toBe('damaged');
  });

  it('PDF больше предела страниц — «сверка невозможна» с причиной, а не минуты разбора', async () => {
    const tooLong = async () => { throw Object.assign(new Error('pages'), { name: 'PageLimitException' }); };
    expect(await pdfText(Buffer.from('%PDF'), tooLong)).toBe('too_long');
    const result = await comparePdf(Buffer.from('%PDF'), [TEMPLATE], tooLong);
    expect(result.verdict).toBe('impossible');
    expect(result.summary).toMatch(/больше 300 страниц/);
  });

  it('PDF, распознанный со скана, помечается', async () => {
    const result = await pdfText(Buffer.from('%PDF-1.4 /Producer (ABBYY FineReader 15)'), extractor(pdfPages(BODY)));
    expect(typeof result === 'object' && result.ocr).toBe(true);
  });
});

describe('сверка PDF', () => {
  it('PDF из Word без правок — «соответствует»', async () => {
    const result = await comparePdf(Buffer.from('%PDF-1.7'), [TEMPLATE], extractor(pdfPages(BODY)));
    expect(result.verdict).toBe('match');
    expect(result.flags.pdf).toBe(true);
  });

  it('правка в пункте находится и привязывается к пункту эталона', async () => {
    const edited = BODY.map((l) => l.replace('10 рабочих дней', '45 календарных дней'));
    const result = await comparePdf(Buffer.from('%PDF-1.7'), [TEMPLATE], extractor(pdfPages(edited)));
    expect(result.verdict).toBe('differs');
    expect(result.findings[0]!.reference).toContain('Оплата производится');
    expect(result.findings[0]!.words).toEqual([
      { op: 'removed', text: '10 рабочих' }, { op: 'added', text: '45 календарных' },
    ]);
  });

  it('значение поля сверяется с ожидаемым и в PDF', async () => {
    const result = await comparePdf(Buffer.from('%PDF-1.7'),
      [{ ...TEMPLATE, expected: new Map([['party.inn', '7701234568']]) }], extractor(pdfPages(BODY)));
    expect(result.counts.value).toBe(1);
    expect(result.findings.find((f) => f.type === 'value')?.field?.actual).toBe('7701234567');
  });

  it('скан — «сверка невозможна» с подсказкой', async () => {
    const result = await comparePdf(Buffer.from('%PDF-1.7'), [TEMPLATE], extractor('   \n  '));
    expect(result.verdict).toBe('impossible');
    expect(result.summary).toContain('скан');
  });
});

describe('сверка файла', () => {
  it('.doc и мусор — «сверка невозможна» с человеческой причиной', async () => {
    const ole = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(64)]);
    const result = await compareFile(ole, [TEMPLATE]);
    expect(result.verdict).toBe('impossible');
    expect(result.summary).toContain('.doc или документ под паролем');
    expect((await compareFile(Buffer.from('{\\rtf1 x}'), [TEMPLATE])).summary).toContain('RTF');
  });

  it('.docx идёт по абзацам', async () => {
    const docx = await buildDocx({ body: BODY.slice(0, 1).concat([BODY[1]!.replace('-', '') + BODY[2], ...BODY.slice(3)]) });
    const result = await compareFile(docx, [TEMPLATE]);
    expect(result.flags.pdf).toBe(false);
    expect(result.verdict).toBe('match');
  });

  it('настоящий PDF читается через pdf.js', async () => {
    const result = await compareFile(minimalPdf('Hello world from a PDF that has a text layer'), [TEMPLATE]);
    // Текста меньше 200 знаков — для сверки это скан, но файл разобран, а не «повреждён».
    expect(result.summary).toContain('скан');
  });
});

/** Минимальный PDF с текстовым слоем (Helvetica, латиница) — собран вручную. */
function minimalPdf(text: string): Buffer {
  const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
