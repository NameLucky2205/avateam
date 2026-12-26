import { describe, it, expect } from 'vitest';

import { anchorOf, withAnchors, tocHtml, stripToc } from './page-toc';

/**
 * Оглавление страницы записи.
 *
 * Проверяем места, где оглавление ломается незаметно: повторяющиеся заголовки
 * (обе ссылки уводят на первый), заголовок с цифры (невалидный селектор),
 * разметка внутри заголовка и повторная сборка (оглавление, попавшее в само
 * оглавление).
 */
describe('якоря', () => {
  it('кириллица сохраняется, а не транслитерируется', () => {
    // Транслитерация делает якорь нечитаемым и зависит от правил.
    expect(anchorOf('Порядок работ', new Set())).toBe('порядок-работ');
  });

  it('одинаковые заголовки получают разные якоря', () => {
    const taken = new Set<string>();
    const first = anchorOf('Условия', taken); taken.add(first);
    const second = anchorOf('Условия', taken); taken.add(second);
    // Иначе обе ссылки в оглавлении вели бы на первый раздел.
    expect(first).not.toBe(second);
    expect(second).toBe('условия-2');
  });

  it('якорь не начинается с цифры', () => {
    // «#2-этап» — невалидный селектор, ссылка бы не работала.
    expect(anchorOf('2 этап', new Set())).not.toMatch(/^\d/);
  });

  it('знаки препинания не попадают в якорь', () => {
    expect(anchorOf('Сроки: этап №1 (важно!)', new Set())).toMatch(/^[\p{L}\p{N}-]+$/u);
  });
});

describe('простановка якорей и сбор пунктов', () => {
  it('собирает заголовки всех уровней', () => {
    const html = '<h1>Техзадание</h1><p>текст</p><h2>Этапы</h2><h3>Первый</h3>';
    const { entries } = withAnchors(html);
    expect(entries.map((e) => [e.level, e.text])).toEqual([
      [1, 'Техзадание'], [2, 'Этапы'], [3, 'Первый'],
    ]);
  });

  it('проставляет id в разметку', () => {
    const { html } = withAnchors('<h2>Порядок работ</h2>');
    expect(html).toContain('id="порядок-работ"');
  });

  it('текст берётся без вложенной разметки', () => {
    const { entries } = withAnchors('<h2><strong>Важный</strong> раздел</h2>');
    expect(entries[0]!.text).toBe('Важный раздел');
  });

  it('существующий id сохраняется — на него могли сослаться снаружи', () => {
    const { html, entries } = withAnchors('<h2 id="старый-якорь">Раздел</h2>');
    expect(html).toContain('id="старый-якорь"');
    expect(entries[0]!.id).toBe('старый-якорь');
  });

  it('пустой заголовок пропускается', () => {
    // Пустая строка-заголовок остаётся при наборе постоянно.
    const { entries } = withAnchors('<h2></h2><h2>Настоящий</h2>');
    expect(entries.map((e) => e.text)).toEqual(['Настоящий']);
  });

  it('атрибуты заголовка не теряются', () => {
    const { html } = withAnchors('<h2 style="text-align: center">Раздел</h2>');
    expect(html).toContain('style="text-align: center"');
    expect(html).toContain('id=');
  });

  it('повторный проход не плодит дубли id', () => {
    const once = withAnchors('<h2>Раздел</h2>').html;
    const twice = withAnchors(once).html;
    expect(twice).toBe(once);
    expect((twice.match(/id=/g) ?? []).length).toBe(1);
  });
});

describe('разметка оглавления', () => {
  it('пустой список даёт пустую строку', () => {
    // Блок «Содержание» без содержания — мусор на странице.
    expect(tocHtml([])).toBe('');
  });

  it('ссылки ведут на якоря', () => {
    const { entries } = withAnchors('<h1>Техзадание</h1><h2>Этапы</h2>');
    const nav = tocHtml(entries);
    expect(nav).toContain('href="#техзадание"');
    expect(nav).toContain('href="#этапы"');
    expect(nav).toContain('data-toc');
  });

  it('уровень задаётся классом, а не вложенностью', () => {
    // Заголовки часто идут не по порядку (h1 → h3), и восстановленная иерархия
    // врала бы о структуре документа.
    const nav = tocHtml([{ level: 3, text: 'Глубокий', id: 'глубокий' }]);
    expect(nav).toContain('toc-l3');
  });

  it('разметка в тексте заголовка экранируется', () => {
    const nav = tocHtml([{ level: 1, text: '<script>alert(1)</script>', id: 'x' }]);
    expect(nav).not.toContain('<script>');
    expect(nav).toContain('&lt;script&gt;');
  });
});

describe('пересборка', () => {
  it('старое оглавление вырезается перед сборкой нового', () => {
    // Иначе при втором нажатии оглавление попадёт в само оглавление.
    const withNav = '<nav data-toc="1"><ul><li>старое</li></ul></nav><h1>Раздел</h1>';
    const stripped = stripToc(withNav);
    expect(stripped).not.toContain('data-toc');
    expect(stripped).toContain('<h1>Раздел</h1>');
  });

  it('обычный nav не трогаем', () => {
    const html = '<nav class="меню"><a href="/">домой</a></nav>';
    expect(stripToc(html)).toBe(html);
  });

  it('повторная сборка даёт тот же результат', () => {
    const source = '<h1>Техзадание</h1><h2>Этапы</h2>';
    const build = (html: string): string => {
      const { html: anchored, entries } = withAnchors(stripToc(html));
      return tocHtml(entries) + anchored;
    };
    expect(build(build(source))).toBe(build(source));
  });
});
