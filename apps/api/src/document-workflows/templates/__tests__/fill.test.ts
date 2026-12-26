import { describe, expect, it } from 'vitest';
import { analyzeTemplate, fillTemplate, TemplateError } from '../docx/fill.js';
import { docxContent } from '../docx/text.js';
import { DocxError } from '../docx/zip.js';
import { buildDocx, rezip, unzipParts } from './docx-fixtures.js';

/**
 * Договор формируется из шаблона Word на месте: всё оформление остаётся, а
 * меняется только текст полей. Самое коварное — Word разбивает набранный
 * тег на несколько кусков текста с разным оформлением; поле при этом обязано
 * заполниться и сохранить оформление того места, где оно начиналось.
 */
const values = (entries: Record<string, string | null>) => new Map(Object.entries(entries));
const xmlOf = (buf: Buffer, part = 'word/document.xml') => unzipParts(buf).get(part)?.toString('utf8') ?? '';

function problems(fn: () => unknown): string[] {
  try {
    fn();
  } catch (e) {
    if (e instanceof TemplateError) return [...e.problems];
    throw e;
  }
  return [];
}

describe('разбор шаблона при загрузке', () => {
  it('находит поля по порядку и помнит необязательные', async () => {
    const buf = await buildDocx({ body: ['Договор № {{doc.number}} от {{doc.date_quoted}}', 'КПП {{party.kpp?}}, ИНН {{party.inn}}'] });
    expect(analyzeTemplate(buf).fields).toEqual([
      { key: 'doc.number', optional: false },
      { key: 'doc.date_quoted', optional: false },
      { key: 'party.kpp', optional: true },
      { key: 'party.inn', optional: false },
    ]);
  });

  it('видит поля, разбитые Word на куски, и поля в колонтитулах', async () => {
    const buf = await buildDocx({
      body: [['ИНН: ', { text: '{{par', bold: true }, { text: 'ty.in', italics: true }, 'n}}']],
      header: ['Договор № {{doc.number}}'],
      footer: ['{{our.name}}'],
    });
    expect(analyzeTemplate(buf).fields.map((f) => f.key).sort()).toEqual(['doc.number', 'our.name', 'party.inn']);
  });

  // Жучок №223: поля в сносках и концевых сносках проверка шаблона не видела.
  it('видит поля в сносках и концевых сносках', async () => {
    const buf = await buildDocx({ body: ['Договор № {{doc.number}}'], footnotes: ['ИНН {{party.inn}}'], endnotes: ['{{our.name}}, КПП {{our.kpp?}}'] });
    expect(analyzeTemplate(buf).fields.map((f) => f.key).sort()).toEqual(['doc.number', 'our.kpp', 'our.name', 'party.inn']);
  });

  it('ошибка в поле сноски — отказ, как в теле', async () => {
    const buf = await buildDocx({ body: ['Договор'], footnotes: ['ИНН {{party.innn}}'], endnotes: ['{{contract.amount * 2}}'] });
    const list = problems(() => analyzeTemplate(buf));
    expect(list).toContain('Неизвестное поле {{party.innn}} — возможно, {{party.inn}}');
    expect(list.some((p) => p.includes('без выражений'))).toBe(true);
  });

  it('называет все ошибки разом и по-русски, с подсказкой опечатки', async () => {
    const buf = await buildDocx({ body: ['{{party.innn}} и {{contract.amount * 2}} и {{@raw}}'] });
    const list = problems(() => analyzeTemplate(buf));
    expect(list).toContain('Неизвестное поле {{party.innn}} — возможно, {{party.inn}}');
    expect(list.some((p) => p.includes('без выражений'))).toBe(true);
    expect(list.some((p) => p.includes('{{@'))).toBe(true);
  });

  it('циклы и условия не принимаются', async () => {
    const buf = await buildDocx({ body: ['{{#items}}', '{{party.name}}', '{{/items}}'] });
    expect(problems(() => analyzeTemplate(buf)).join(' ')).toContain('Циклы и условия');
  });

  it('незакрытое поле — с подсказкой, что дописать', async () => {
    const buf = await buildDocx({ body: ['ИНН {{party.inn и дальше текст'] });
    expect(problems(() => analyzeTemplate(buf)).join(' ')).toContain('Не закрыто поле');
  });

  it('смена разделителей {{=<% %>=}} не работает', async () => {
    const buf = await buildDocx({ body: ['{{=<% %>=}} <%party.inn%>'] });
    expect(problems(() => analyzeTemplate(buf)).length).toBeGreaterThan(0);
  });

  it('файл с макросом шаблоном не становится', async () => {
    const buf = rezip(await buildDocx({ body: ['{{party.inn}}'] }), (p) => p.set('word/vbaProject.bin', Buffer.from('x')));
    expect(() => analyzeTemplate(buf)).toThrow(DocxError);
  });
});

describe('заполнение шаблона', () => {
  it('подставляет значение и сохраняет оформление места, где начинался тег', async () => {
    const buf = await buildDocx({ body: [['ИНН: ', { text: '{{par', bold: true }, { text: 'ty.inn}}', italics: true }]] });
    const xml = xmlOf(fillTemplate(buf, values({ 'party.inn': '7701234567' })));
    expect(xml).not.toContain('{{');
    expect(xml).toMatch(/<w:r>\s*<w:rPr>\s*<w:b\/>[\s\S]*?<w:t[^>]*>7701234567<\/w:t>/);
  });

  it('заполняет колонтитулы', async () => {
    const buf = await buildDocx({ body: ['Текст'], header: ['№ {{doc.number}}'], footer: ['{{our.name}}'] });
    const out = fillTemplate(buf, values({ 'doc.number': 'У-015/26', 'our.name': 'ООО «Наша»' }));
    const parts = unzipParts(out);
    const header = [...parts].find(([n]) => n.startsWith('word/header'))?.[1].toString('utf8') ?? '';
    const footer = [...parts].find(([n]) => n.startsWith('word/footer'))?.[1].toString('utf8') ?? '';
    expect(header).toContain('У-015/26');
    expect(footer).toContain('ООО «Наша»');
  });

  it('спецсимволы остаются текстом, а не разметкой', async () => {
    const buf = await buildDocx({ body: ['{{party.name}}'] });
    const xml = xmlOf(fillTemplate(buf, values({ 'party.name': 'ООО "Ромашка" & <Ко></w:t>' })));
    expect(xml).toContain('ООО &quot;Ромашка&quot; &amp; &lt;Ко&gt;&lt;/w:t&gt;');
    expect(xml).not.toContain('<Ко>');
  });

  it('перевод строки в значении становится переносом строки Word', async () => {
    const buf = await buildDocx({ body: ['{{party.legal_address}}'] });
    const xml = xmlOf(fillTemplate(buf, values({ 'party.legal_address': 'г. Москва\nул. Тверская, 7' })));
    expect(xml).toContain('<w:br/>');
  });

  it('пустое обязательное поле — отказ со списком по-русски, необязательное — пустота', async () => {
    const buf = await buildDocx({ body: ['ИНН {{party.inn}}, КПП {{party.kpp?}}, ОГРН {{party.ogrn}}'] });
    try {
      fillTemplate(buf, values({ 'party.inn': '', 'party.kpp': null }));
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(TemplateError);
      const err = e as TemplateError;
      expect(err.missing.map((m) => m.label)).toEqual(['ИНН контрагента', 'ОГРН контрагента']);
      expect(err.message).toBe('Заполните поля: ИНН контрагента, ОГРН контрагента');
    }
    const ok = xmlOf(fillTemplate(buf, values({ 'party.inn': '7701234567', 'party.ogrn': '1027700123456' })));
    expect(ok).toContain('КПП ,');
  });

  it('невидимые управляющие символы из данных не ломают документ', async () => {
    const buf = await buildDocx({ body: ['{{party.name}}'] });
    const xml = xmlOf(fillTemplate(buf, values({ 'party.name': 'ООО\u0001 Ромашка' })));
    expect(xml).toContain('ООО Ромашка');
  });
});

// GitLab #124: «до {{contract.due_date_text}}.» давало «до 20 октября 2026 г..».
describe('точка после значения, которое само кончается точкой', () => {
  it('вторая точка убирается — и в том же фрагменте, и если Word отнёс её в соседний', async () => {
    const buf = await buildDocx({ body: ['Срок: до {{contract.due_date_text}}.', [{ text: '{{contract.vat_text}}' }, { text: '.', bold: true }]] });
    const xml = xmlOf(fillTemplate(buf, values({ 'contract.due_date_text': '20 октября 2026 г.', 'contract.vat_text': 'НДС — 2 000,00 руб.' })));
    expect(xml).toContain('до 20 октября 2026 г.<');
    expect(xml).not.toContain('г..');
    expect(xml).not.toMatch(/руб\.(<[^>]*>)*\./);
    expect(xml).not.toContain('');
  });

  it('многоточие и точка после значения без точки остаются как есть', async () => {
    const buf = await buildDocx({ body: ['{{doc.city}}. Далее {{contract.due_date_text}}...'] });
    const xml = xmlOf(fillTemplate(buf, values({ 'doc.city': 'Якутск', 'contract.due_date_text': '1 мая 2027 г.' })));
    expect(xml).toContain('Якутск. Далее 1 мая 2027 г....');
  });
});

// Жучок №223: подстановка в сносках — как в теле договора.
describe('сноски при формировании', () => {
  it('поля в сносках и концевых сносках заполняются, разметка сносок остаётся', async () => {
    const buf = await buildDocx({ body: ['Договор № {{doc.number}}'],
      footnotes: [['ИНН ', { text: '{{party', bold: true }, '.inn}}']], endnotes: ['Исполнитель: {{our.name}}'] });
    const out = fillTemplate(buf, values({ 'doc.number': 'У-015/26', 'party.inn': '7701234567', 'our.name': 'ООО «Наша»' }));
    const footnotes = xmlOf(out, 'word/footnotes.xml');
    const endnotes = xmlOf(out, 'word/endnotes.xml');
    expect(footnotes).toContain('7701234567');
    expect(footnotes).not.toContain('{{');
    expect(footnotes).toContain('w:type="separator"');
    expect(endnotes).toContain('ООО «Наша»');
    expect(endnotes).not.toContain('{{');
    expect(xmlOf(out)).toContain('w:endnoteReference');
    // Готовый договор разбирается заново тем же разбором, что и сверка.
    expect(docxContent(out).blocks.filter((b) => b.part !== 'body').map((b) => [b.part, b.text.trim()]))
      .toEqual([['footnote', 'ИНН 7701234567'], ['endnote', 'Исполнитель: ООО «Наша»']]);
  });

  it('пустое обязательное поле в сноске — отказ со списком, а не пустота в договоре', async () => {
    const buf = await buildDocx({ body: ['Договор'], footnotes: ['ИНН {{party.inn}}'], endnotes: ['{{our.name}}'] });
    const error = (() => { try { fillTemplate(buf, values({})); } catch (e) { return e; } return null; })();
    expect(error).toBeInstanceOf(TemplateError);
    expect((error as TemplateError).missing.map((m) => m.key).sort()).toEqual(['our.name', 'party.inn']);
  });
});
