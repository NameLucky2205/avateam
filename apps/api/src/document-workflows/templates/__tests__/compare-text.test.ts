import { describe, expect, it } from 'vitest';
import { cleanText, normalizeToken, stripNumbering, tokenize, tokensKey } from '../compare/tokens.js';
import {
  coverage, documentBlocks, matchWindows, MAX_WINDOW_TOKENS, referenceBlocks, shingles, similarity,
} from '../compare/blocks.js';
import { sameFieldValue, valueMismatches } from '../compare/values.js';
import type { TextBlock } from '../docx/text.js';

/**
 * Нормализация и «окна» полей — фундамент сверки. Что здесь прощается, того
 * человек в документе не различает; что здесь не прощается, то и будет
 * показано отличием. Ошибка в одну сторону — ложные отличия и недоверие к
 * сверке, в другую — пропущенная правка клиента в договоре.
 */
const block = (text: string, part: TextBlock['part'] = 'body'): TextBlock => ({ part, kind: 'paragraph', text });
const key = (text: string) => tokensKey(stripNumbering(tokenize(cleanText(text))));
const ref = (text: string) => referenceBlocks([block(text)])[0]!;
const doc = (text: string) => documentBlocks([block(text)])[0]!;

describe('нормализация текста', () => {
  it('прощает регистр, ё, кавычки, тире и пробелы', () => {
    expect(key('Заказчик «Ромашка» — ООО')).toBe(key('заказчик "ромашка" - ооо'));
    expect(key('Всё  объёмы работ')).toBe(key('все объемы работ'));
    expect(key('г. Москва')).toBe(key('г.Москва'));
    expect(normalizeToken('Ё')).toBe('е');
  });

  it('мягкий перенос и невидимые пробелы не мешают', () => {
    expect(key('дого­вор​ подряда')).toBe(key('договор подряда'));
  });

  it('«120 000,00» и «120000,00» — одно число', () => {
    expect(key('Цена 120 000,00 руб.')).toBe(key('Цена 120000,00 руб.'));
    expect(key('1 234 567')).toBe(key('1234567'));
  });

  it('ведущая нумерация пункта отрезается, число в тексте — нет', () => {
    expect(key('3.1. Цена договора')).toBe(key('Цена договора'));
    expect(key('3.1 Цена договора')).toBe(key('Цена договора'));
    expect(key('а) поставка')).toBe(key('поставка'));
    expect(key('(2) поставка')).toBe(key('поставка'));
    expect(key('IV. Сроки')).toBe(key('Сроки'));
    expect(key('2026 год')).not.toBe(key('год'));
  });

  it('кириллица делится на слова, а не на буквы', () => {
    expect(tokenize('Исполнитель обязуется').map((t) => t.text)).toEqual(['Исполнитель', 'обязуется']);
    expect(tokenize('У-015/26').map((t) => t.norm)).toEqual(['у', '-', '015', '/', '26']);
  });

  it('пустой абзац и абзац из одной нумерации выбрасываются', () => {
    expect(documentBlocks([block('   '), block('1.'), block('—'), block('Текст')]).map((b) => b.text)).toEqual(['Текст']);
  });
});

describe('окна полей', () => {
  it('абзац с полями совпадает при любых значениях и отдаёт их', () => {
    const values = matchWindows(ref('ИНН {{party.inn}}, КПП {{party.kpp}}'), doc('ИНН 7701234567, КПП 770101001'));
    expect(values).toEqual(new Map([['party.inn', ['7701234567']], ['party.kpp', ['770101001']]]));
  });

  it('значение из нескольких слов и знаков забирается целиком', () => {
    const values = matchWindows(ref('Заказчик: {{party.name}}, в лице {{party.signer}}, с одной стороны'),
      doc('Заказчик: ООО «Ромашка», в лице генерального директора Иванова И. И., с одной стороны'));
    expect(values?.get('party.name')).toEqual(['ООО «Ромашка»']);
    expect(values?.get('party.signer')).toEqual(['генерального директора Иванова И. И.']);
  });

  it('отличие вне окон — абзац не совпадает', () => {
    expect(matchWindows(ref('Оплата в течение 10 дней на счёт {{party.bank_account}}'),
      doc('Оплата в течение 30 дней на счёт 40702810938000012345'))).toBeNull();
  });

  it('обязательное окно не бывает пустым, необязательное — бывает', () => {
    expect(matchWindows(ref('КПП {{party.kpp}} ИНН'), doc('КПП ИНН'))).toBeNull();
    expect(matchWindows(ref('КПП {{party.kpp?}} ИНН'), doc('КПП ИНН'))?.get('party.kpp')).toEqual(['']);
  });

  it('окно не поглощает больше предела', () => {
    const long = Array.from({ length: MAX_WINDOW_TOKENS + 5 }, (_, i) => `слово${i}`).join(' ');
    expect(matchWindows(ref('Начало {{contract.subject}} конец'), doc(`Начало ${long} конец`))).toBeNull();
  });

  it('много окон против длинного однообразного текста — быстро, без перебора', () => {
    const template = Array.from({ length: 12 }, () => 'а {{party.name}}').join(' ') + ' конец';
    const started = Date.now();
    expect(matchWindows(ref(template), doc('а '.repeat(3000) + 'нет'))).toBeNull();
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it('абзац без полей сравнивается по нормализованному тексту', () => {
    expect(matchWindows(ref('1.1. Предмет договора'), doc('Предмет  договора'))).toEqual(new Map());
  });
});

describe('похожесть и покрытие', () => {
  it('окно засчитывается за слово документа: реквизиты похожи', () => {
    expect(similarity(ref('Заказчик: {{party.name}}, ИНН {{party.inn}}'), doc('Заказчик: ООО Ромашка, ИНН 7701234567'))).toBeGreaterThan(0.8);
  });

  it('разные по смыслу пункты непохожи', () => {
    expect(similarity(ref('Срок оказания услуг — один год'), doc('Стороны освобождаются от ответственности при форс-мажоре'))).toBeLessThan(0.5);
  });

  it('покрытие по шинглам: свой текст — почти целиком, чужой — нет', () => {
    const template = referenceBlocks([block('Исполнитель обязуется оказать услуги по сопровождению программ'),
      block('Заказчик обязуется принять и оплатить услуги {{contract.amount}} рублей')]);
    const own = shingles(documentBlocks([block('Исполнитель обязуется оказать услуги по сопровождению программ'),
      block('Заказчик обязуется принять и оплатить услуги 120 000,00 рублей')]));
    const alien = shingles(documentBlocks([block('Арендодатель передаёт помещение во временное пользование')]));
    expect(coverage(shingles(template), own)).toBe(1);
    expect(coverage(shingles(template), alien)).toBe(0);
  });
});

describe('сверка значений полей', () => {
  it('ИНН и счета — по цифрам, даты — как даты, суммы — как числа', () => {
    expect(sameFieldValue('party.inn', '7701234567', '7701 234 567')).toBe(true);
    expect(sameFieldValue('party.inn', '7701234567', '7701234568')).toBe(false);
    expect(sameFieldValue('doc.date', '12.10.2026', '«12» октября 2026 г.')).toBe(true);
    expect(sameFieldValue('doc.date', '12.10.2026', '13.10.2026')).toBe(false);
    expect(sameFieldValue('contract.amount', '120 000,00', '120000 руб.')).toBe(true);
    expect(sameFieldValue('contract.amount', '120 000,00', '125 000,00')).toBe(false);
    expect(sameFieldValue('party.name', 'ООО «Ромашка»', 'ооо "ромашка"')).toBe(true);
  });

  it('неизвестное ожидаемое не сверяем, известное — называем по-русски', () => {
    const captured = new Map([['party.inn', ['7701234568']], ['party.kpp', ['1']]]);
    expect(valueMismatches(captured, new Map([['party.inn', '7701234567'], ['party.kpp', null]]))).toEqual([
      { key: 'party.inn', label: 'ИНН контрагента', expected: '7701234567', actual: '7701234568' },
    ]);
  });
});
