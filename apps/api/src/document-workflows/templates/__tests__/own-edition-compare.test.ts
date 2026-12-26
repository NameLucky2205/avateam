import { describe, expect, it } from 'vitest';
import { buildDocx } from './docx-fixtures.js';
import { fillTemplate } from '../docx/fill.js';
import { docxContent } from '../docx/text.js';
import { compareFile } from '../compare/file.js';

const BODY = [
  'ДОГОВОР ОКАЗАНИЯ УСЛУГ № {{doc.number}}',
  'г. {{doc.city}} {{doc.date_quoted}}',
  '1.1. Исполнитель обязуется оказать услуги по сопровождению программ 1С, а Заказчик обязуется принять и оплатить их.',
  '2.1. Стоимость услуг составляет {{contract.amount_full}}, {{contract.vat_text}}.',
  '2.2. Оплата производится в течение 10 рабочих дней с даты выставления счёта.',
  'Заказчик: {{party.name}}, ИНН {{party.inn}}, КПП {{party.kpp?}}',
  'Исполнитель: {{our.name}}, ИНН {{our.inn}}',
];

describe('сверка своей редакции', () => {
  it('два поля подряд и пустое необязательное — своя редакция «соответствует»', async () => {
    const tpl = await buildDocx({ body: BODY });
    const values = new Map<string, string | null>([
      ['doc.number', 'T1-001/26'], ['doc.city', 'Москва'], ['doc.date_quoted', '«13» октября 2026 г.'],
      ['contract.amount_full', '120 000,00 (сто двадцать тысяч) рублей 00 копеек'], ['contract.vat_text', 'в т. ч. НДС 22 %'],
      ['party.name', 'ООО «Ромашка»'], ['party.inn', '7701234567'], ['party.kpp', null],
      ['our.name', 'ООО «Наша»'], ['our.inn', '7700000001'],
    ]);
    const filled = fillTemplate(tpl, values);
    const result = await compareFile(filled, [{ id: 'edition:1', kind: 'edition', blocks: docxContent(tpl, 'template').blocks, expected: values }]);
    expect(result.verdict).toBe('match');
  });
});
