import { describe, expect, it } from 'vitest';
import { analyzeTemplate, fillTemplate } from '../docx/fill.js';
import { inspectDocx } from '../docx/inspect.js';
import { SAMPLE_PARAGRAPHS, sampleTemplateDocx } from '../sample.js';
import { unzipParts } from './docx-fixtures.js';

describe('образец шаблона договора', () => {
  const buf = sampleTemplateDocx();

  it('проходит проверку загружаемого шаблона: архив, теги каталога', () => {
    expect(() => inspectDocx(buf, 'template')).not.toThrow();
    const { fields } = analyzeTemplate(buf);
    const keys = fields.map(field => field.key);
    expect(keys).toEqual(expect.arrayContaining(['doc.number', 'party.requisites', 'our.requisites', 'contract.amount_full']));
  });

  it('каждое поле в тексте образца — из каталога (иначе analyzeTemplate бросил бы ошибку)', () => {
    const tags = SAMPLE_PARAGRAPHS.join(' ').match(/\{\{[^}]+\}\}/g) ?? [];
    expect(tags.length).toBeGreaterThan(15);
    expect(new Set(analyzeTemplate(buf).fields.map(field => field.key)).size).toBeGreaterThan(15);
  });

  it('без обязательных значений не формируется — объясняет, что заполнить', () => {
    expect(() => fillTemplate(buf, new Map())).toThrow();
  });
});

/** Все поля образца заполнены, кроме необязательных реквизитов клиента — как у QA-контрагента #60846. */
function qaValues(): Map<string, string | null> {
  const values = new Map<string, string | null>();
  for (const key of analyzeTemplate(sampleTemplateDocx()).fields.map((f) => f.key)) values.set(key, `[${key}]`);
  values.set('contract.due_date_text', '20 октября 2026 г.');
  values.set('contract.end_date_text', '20 октября 2026 г.');
  values.set('contract.vat_text', 'в том числе НДС 20 % — 2 000,00 руб.');
  values.set('party.requisites', 'ИНН 1435000008, адрес: г. Якутск');
  return values;
}

function filledText(): string {
  const xml = unzipParts(fillTemplate(sampleTemplateDocx(), qaValues())).get('word/document.xml')!.toString('utf8');
  return [...xml.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join('\n');
}

describe('договор из образца готов к подписанию (GitLab #124)', () => {
  it('после «г.» и «руб.» — одна точка', () => {
    const text = filledText();
    expect(text).toContain('Срок оказания услуг: до 20 октября 2026 г.');
    expect(text).toContain('в том числе НДС 20 % — 2 000,00 руб.');
    expect(text).not.toMatch(/г\.\.|руб\.\./);
  });

  it('пустые реквизиты не оставляют «КПП , ОГРН , р/с  в , БИК , к/с .»', () => {
    const text = filledText();
    expect(text).toContain('Заказчик: [party.legal_name], ИНН 1435000008, адрес: г. Якутск.');
    expect(text).not.toMatch(/КПП ,|р\/с\s+в ,|к\/с \./);
  });

  it('служебного раздела «Как пользоваться образцом» в договоре нет', () => {
    expect(SAMPLE_PARAGRAPHS.join('\n')).not.toContain('Как пользоваться образцом');
    expect(filledText()).not.toContain('удалите этот раздел');
  });
});
