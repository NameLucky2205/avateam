import { describe, expect, it } from 'vitest';
import { checkTag, suggestField, summarizeTags } from '../fields.js';

/**
 * Теги шаблона пишет человек в Word, и ошибается он предсказуемо: опечатка,
 * лишний пробел, заглавная буква после автозамены. Отвечать надо подсказкой,
 * а не «ошибкой валидации». И при этом ни одно выражение, цикл или вставка
 * разметки не должны дойти до движка шаблонов.
 */
describe('тег шаблона', () => {
  it('известное поле принимается, пробелы внутри скобок не мешают', () => {
    expect(checkTag('party.inn')).toEqual({ ok: true, tag: { key: 'party.inn', optional: false } });
    expect(checkTag('  doc.date_text  ')).toEqual({ ok: true, tag: { key: 'doc.date_text', optional: false } });
  });

  it('знак ? в конце делает поле необязательным', () => {
    expect(checkTag('party.kpp?')).toEqual({ ok: true, tag: { key: 'party.kpp', optional: true } });
    expect(checkTag(' party.kpp ? ')).toEqual({ ok: true, tag: { key: 'party.kpp', optional: true } });
  });

  it('заглавная буква после автозамены Word не ломает поле', () => {
    expect(checkTag('Party.INN')).toEqual({ ok: true, tag: { key: 'party.inn', optional: false } });
  });

  it('на опечатку отвечает подсказкой ближайшего поля', () => {
    const result = checkTag('party.innn');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toBe('Неизвестное поле {{party.innn}} — возможно, {{party.inn}}');
  });

  it('поле без группы подсказывает поле контрагента', () => {
    const result = checkTag('inn');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain('возможно, {{party.inn}}');
  });

  it('совсем незнакомое поле — без выдуманной подсказки', () => {
    const result = checkTag('weather.today');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toContain('Неизвестное поле {{weather.today}}');
      expect(result.message).not.toContain('возможно');
    }
  });

  it('служебные свойства объекта полями не считаются', () => {
    for (const raw of ['__proto__', 'party.__proto__', 'constructor', 'party.constructor', 'prototype']) {
      const result = checkTag(raw);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.message).toContain('Недопустимое имя поля');
    }
  });

  it('выражения и формулы не принимаются', () => {
    for (const raw of ['contract.amount * 2', 'party.inn | upper', 'a+b', 'party["inn"]', 'x()', '{{party.inn}}']) {
      const result = checkTag(raw);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.message).toContain('только имя поля');
    }
  });

  it('циклы и условия отклоняются — и по префиксу, и по признаку движка', () => {
    for (const raw of ['#items', '/items', '^items', '-w:p items']) {
      const result = checkTag(raw);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.message).toContain('Циклы и условия');
    }
    const byModule = checkTag('items', 'loop');
    expect(byModule.ok).toBe(false);
  });

  it('вставка сырой разметки {{@…}} отклоняется', () => {
    const result = checkTag('@raw');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain('{{@');
    expect(checkTag('raw', 'rawxml').ok).toBe(false);
  });

  it('пустые скобки — с подсказкой, что вписать', () => {
    const result = checkTag('   ');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain('Пустое поле');
  });

  it('слишком длинный тег не разбирается', () => {
    expect(checkTag('a'.repeat(300)).ok).toBe(false);
  });
});

describe('подсказка поля', () => {
  it('находит ближайшее поле с учётом перестановки букв', () => {
    expect(suggestField('party.inm')).toBe('party.inn');
    expect(suggestField('party.ogrm')).toBe('party.ogrn');
    expect(suggestField('doc.dtae')).toBe('doc.date');
    expect(suggestField('contract.ammount')).toBe('contract.amount');
  });

  it('не подсказывает, если ничего похожего нет', () => {
    expect(suggestField('zzzzzz.qqqqq')).toBeNull();
  });
});

describe('список полей шаблона', () => {
  it('поле, обязательное хоть в одном месте, остаётся обязательным', () => {
    expect(summarizeTags([
      { key: 'party.kpp', optional: true },
      { key: 'party.inn', optional: false },
      { key: 'party.kpp', optional: false },
      { key: 'party.inn', optional: true },
    ])).toEqual([
      { key: 'party.kpp', optional: false },
      { key: 'party.inn', optional: false },
    ]);
  });

  it('порядок — по первому появлению в документе', () => {
    expect(summarizeTags([
      { key: 'doc.number', optional: false },
      { key: 'doc.date', optional: true },
    ]).map((t) => t.key)).toEqual(['doc.number', 'doc.date']);
  });
});
