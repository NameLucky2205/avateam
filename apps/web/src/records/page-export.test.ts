// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { pageToMarkdown, pageToHtmlFile } from './page-export';

/**
 * Выгрузка страницы. Файл уходит наружу — заказчику, в переписку, в архив, —
 * поэтому важнее всего, чтобы содержимое не потерялось и не поехало: таблица без
 * разделителя перестаёт быть таблицей, а чек-лист без отметок теряет смысл.
 */
describe('выгрузка в Markdown', () => {
  it('переносит заголовки и абзацы', () => {
    const md = pageToMarkdown('<h1>Техзадание</h1><p>Первый абзац</p><h2>Этапы</h2>');
    expect(md).toContain('# Техзадание');
    expect(md).toContain('Первый абзац');
    expect(md).toContain('## Этапы');
  });

  it('сохраняет отметки чек-листа', () => {
    const md = pageToMarkdown(
      '<ul data-type="taskList">' +
      '<li data-checked="true"><label><input type="checkbox" checked></label><div><p>сделано</p></div></li>' +
      '<li data-checked="false"><label><input type="checkbox"></label><div><p>в работе</p></div></li></ul>'
    );
    expect(md).toContain('- [x] сделано');
    expect(md).toContain('- [ ] в работе');
  });

  it('таблица получает строку-разделитель, без неё это не таблица', () => {
    const md = pageToMarkdown('<table><tbody><tr><th>Этап</th><th>Срок</th></tr><tr><td>Обследование</td><td>5 дней</td></tr></tbody></table>');
    expect(md).toContain('| Этап | Срок |');
    expect(md).toContain('| --- | --- |');
    expect(md).toContain('| Обследование | 5 дней |');
  });

  it('переносит списки, цитаты, код и разделитель', () => {
    const md = pageToMarkdown('<ul><li>раз</li><li>два</li></ul><blockquote>важно</blockquote><pre><code>npm i</code></pre><hr>');
    expect(md).toContain('- раз');
    expect(md).toContain('> важно');
    expect(md).toContain('```');
    expect(md).toContain('npm i');
    expect(md).toContain('---');
  });

  it('строчное оформление и ссылки', () => {
    const md = pageToMarkdown('<p><strong>жирный</strong> и <em>курсив</em>, <a href="https://ok.ru">ссылка</a></p>');
    expect(md).toContain('**жирный**');
    expect(md).toContain('*курсив*');
    expect(md).toContain('[ссылка](https://ok.ru)');
  });

  it('упоминание остаётся читаемым текстом', () => {
    const md = pageToMarkdown('<p>Отдал <span data-mention="user" data-id="7">@petrov</span></p>');
    expect(md).toContain('@petrov');
    expect(md).not.toContain('data-mention');
  });

  it('заголовок записи становится верхним заголовком файла', () => {
    expect(pageToMarkdown('<p>текст</p>', 'Договор 1215').startsWith('# Договор 1215')).toBe(true);
  });

  it('пустая страница не даёт мусора', () => {
    expect(pageToMarkdown('').trim()).toBe('');
  });
});

describe('выгрузка в HTML-файл', () => {
  it('самостоятельный файл с заголовком и содержимым', () => {
    const html = pageToHtmlFile('<p>текст</p>', 'Договор 1215');
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain('<title>Договор 1215</title>');
    expect(html).toContain('<p>текст</p>');
    expect(html).toContain('charset="utf-8"');
  });

  it('угловые скобки в названии не ломают разметку файла', () => {
    expect(pageToHtmlFile('<p>x</p>', 'Отчёт <script>')).not.toContain('<script>');
  });
});

describe('оглавление в выгрузке HTML', () => {
  it('добавляется, а заголовки получают якоря', () => {
    const file = pageToHtmlFile('<h1>Техзадание</h1><p>текст</p><h2>Этапы</h2>', 'Договор №1');
    expect(file).toContain('<nav data-toc');
    expect(file).toContain('href="#техзадание"');
    expect(file).toContain('id="этапы"');
  });

  it('документ без заголовков остаётся без блока оглавления', () => {
    // Проверяем сам элемент, а не строку data-toc: селекторы для него есть в
    // <style> всегда, и по ним тест был бы зелёным при пустом оглавлении.
    const file = pageToHtmlFile('<p>просто текст</p>', 'Заметка');
    expect(file).not.toContain('<nav data-toc');
  });

  it('повторная выгрузка не удваивает оглавление', () => {
    // Страница может уже содержать nav из прошлой выгрузки.
    const once = pageToHtmlFile('<h1>Раздел</h1>', 'Док');
    const twice = pageToHtmlFile(once.slice(once.indexOf('<nav data-toc')), 'Док');
    expect((twice.match(/<nav data-toc/g) ?? []).length).toBe(1);
  });
});
