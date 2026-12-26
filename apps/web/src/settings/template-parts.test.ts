import { describe, expect, it } from 'vitest';
import { TEMPLATE_PARTS, settingsScreenOf, templatePartOf } from './template-parts';

/**
 * Жучок №202: в настройках было два пункта рядом — «Шаблоны договоров (Word)»
 * и «Шаблоны документов», — и непонятно, какой нужен. Теперь раздел один,
 * у него две части, и каждая словами говорит, что из неё получается.
 */
describe('раздел «Шаблоны документов»', () => {
  it.each(['constructor', 'unknown-screen', 'toString', '__proto__'])('читает «%s» как самостоятельный ключ, без подмены на шаблон', (screen) => {
    expect(settingsScreenOf(screen, null)).toEqual({ screen, part: null });
    expect(settingsScreenOf(screen, 'word')).toEqual({ screen, part: null });
  });

  it('две части: договоры Word и печатные формы — с объяснением, что в каждой', () => {
    expect(TEMPLATE_PARTS.map(part => [part.key, part.label])).toEqual([['word', 'Договоры Word'], ['print', 'Печатные формы']]);
    expect(TEMPLATE_PARTS[0]!.what).toContain('сделк');
    expect(TEMPLATE_PARTS[1]!.what).toContain('КП');
  });

  it('прежний адрес «Шаблоны договоров (Word)» открывает тот же раздел на части Word', () => {
    expect(settingsScreenOf('contract-templates', null)).toEqual({ screen: 'documents', part: 'word' });
    expect(settingsScreenOf('documents', 'print')).toEqual({ screen: 'documents', part: 'print' });
    expect(settingsScreenOf('documents', null)).toEqual({ screen: 'documents', part: null });
    expect(settingsScreenOf('appearance', 'print')).toEqual({ screen: 'appearance', part: null });
    expect(settingsScreenOf(null, null)).toEqual({ screen: null, part: null });
  });

  it('по умолчанию — договоры Word: из окна сделки зовут добавить шаблон договора', () => {
    expect(templatePartOf(null)).toBe('word');
    expect(templatePartOf('мусор')).toBe('word');
    expect(templatePartOf('print')).toBe('print');
  });
});
