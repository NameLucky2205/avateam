import { describe, it, expect } from 'vitest';
import {
  sanitizeCommentHtml, extractMentions, htmlToPlainText,
} from '../src/comments/rich-text.js';

/**
 * Оформленный комментарий. Очистка на сервере — единственная настоящая защита:
 * очистку в браузере обходит любой прямой запрос к API, а лента показывается
 * всем участникам записи.
 */
describe('очистка HTML комментария', () => {
  it('оставляет обычное форматирование', () => {
    const html = sanitizeCommentHtml('<p>Счёт <strong>оплачен</strong>, см. <em>вложение</em></p><ul><li>акт</li></ul>');
    expect(html).toContain('<strong>оплачен</strong>');
    expect(html).toContain('<li>акт</li>');
  });

  it('вырезает скрипты и обработчики событий', () => {
    const html = sanitizeCommentHtml('<p onclick="alert(1)">текст</p><script>alert(2)</script><img src=x onerror=alert(3)>');
    expect(html).not.toContain('script');
    expect(html).not.toContain('onclick');
    expect(html).not.toContain('onerror');
    expect(html).toContain('текст');
  });

  it('запрещает опасные схемы в ссылках', () => {
    expect(sanitizeCommentHtml('<a href="javascript:alert(1)">клик</a>')).not.toContain('javascript');
    expect(sanitizeCommentHtml('<a href="data:text/html,<script>">клик</a>')).not.toContain('data:');
    expect(sanitizeCommentHtml('<a href="https://ok.ru">клик</a>')).toContain('https://ok.ru');
  });

  it('внешняя ссылка открывается без доступа к нашей вкладке', () => {
    const html = sanitizeCommentHtml('<a href="https://ok.ru">клик</a>');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('target="_blank"');
  });

  it('вёрстка страницы в комментарий не проходит', () => {
    const html = sanitizeCommentHtml('<table><tr><td>да</td></tr></table><img src="https://x/y.png"><div style="position:fixed">нет</div>');
    expect(html).not.toContain('<table');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('style=');
  });

  it('пропускает картинки /api/files/<sha256>, но режет внешние URL, javascript:, data: и svg', () => {
    const sha = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
    const valid = sanitizeCommentHtml(`<p><img src="/api/files/${sha}" alt="scr"></p>`);
    expect(valid).toContain(`<img src="/api/files/${sha}" alt="scr" />`);

    const validExt = sanitizeCommentHtml(`<img src="/api/files/${sha}.png" alt="png">`);
    expect(validExt).toContain(`/api/files/${sha}.png`);

    for (const bad of [
      '<img src="https://evil.com/x.png" alt="ext">',
      '<img src="//evil.com/x.png">',
      '<img src="javascript:alert(1)">',
      '<img src="data:image/png;base64,iVBORw0KGgo=">',
      `<img src="/api/files/${sha}.svg">`,
      '/api/records/10/files/xss.svg',
      '<img src="/api/files/../../etc/passwd">',
    ]) {
      const input = bad.startsWith('<') ? bad : `<img src="${bad}">`;
      expect(sanitizeCommentHtml(input)).not.toContain('<img');
    }
  });

  it('блочный ввод сохраняется: заголовки, чек-лист, разделитель', () => {
    const html = sanitizeCommentHtml(
      '<h2>Итоги</h2><hr><ul data-type="taskList"><li data-checked="true">' +
      '<label><input type="checkbox" checked></label><div><p>сделано</p></div></li></ul>'
    );
    expect(html).toContain('<h2>Итоги</h2>');
    expect(html).toContain('<hr');
    expect(html).toContain('data-type="taskList"');
    expect(html).toContain('data-checked="true"');
    expect(html).toContain('сделано');
  });

  it('галочка в ленте только показывает состояние и не переключается', () => {
    const html = sanitizeCommentHtml('<ul data-type="taskList"><li><label><input type="checkbox"></label></li></ul>');
    expect(html).toContain('disabled');
  });

  it('поля ввода другого рода в комментарий не проходят', () => {
    const html = sanitizeCommentHtml('<input type="password" name="pwd"><input type="text" value="x">');
    expect(html).not.toContain('password');
    expect(html).not.toContain('name=');
  });

  it('оформление текста сохраняется: подчёркивание, маркер, цвет, выравнивание', () => {
    const html = sanitizeCommentHtml(
      '<p style="text-align: center"><u>важно</u> <mark data-color="#fde68a" style="background-color: #fde68a">выделено</mark> ' +
      '<span style="color: #dc2626">красным</span></p>'
    );
    expect(html).toContain('<u>важно</u>');
    expect(html).toContain('background-color:#fde68a');
    expect(html).toContain('color:#dc2626');
    expect(html).toContain('text-align:center');
  });

  it('опасные свойства стиля отбрасываются', () => {
    const html = sanitizeCommentHtml(
      '<p style="position: fixed; top: 0; left: 0; width: 100vw; height: 100vh; z-index: 9999; background: url(https://evil/x)">поверх всего</p>'
    );
    expect(html).not.toContain('position');
    expect(html).not.toContain('z-index');
    expect(html).not.toContain('url(');
    expect(html).toContain('поверх всего');
  });

  it('пустое и не-строка дают пустую строку', () => {
    expect(sanitizeCommentHtml('   ')).toBe('');
    expect(sanitizeCommentHtml(null)).toBe('');
    expect(sanitizeCommentHtml(undefined)).toBe('');
  });
});

describe('упоминания', () => {
  it('находит человека и запись', () => {
    const html = sanitizeCommentHtml(
      '<p>Прошу <span data-mention="user" data-id="7">@petrov</span> проверить ' +
      '<a data-mention="record" data-id="1215" href="/record/1215">Договор 1215</a></p>'
    );
    const mentions = extractMentions(html);
    expect(mentions).toContainEqual({ kind: 'user', id: 7, label: '@petrov' });
    expect(mentions).toContainEqual({ kind: 'record', id: 1215, label: 'Договор 1215' });
  });

  it('одно и то же упоминание дважды не задваивается', () => {
    const html = '<p><span data-mention="user" data-id="7">@a</span> и <span data-mention="user" data-id="7">@a</span></p>';
    expect(extractMentions(html)).toHaveLength(1);
  });

  it('подделанные идентификаторы отбрасываются', () => {
    const html = '<span data-mention="user" data-id="0">@x</span><span data-mention="user" data-id="-1">@y</span>';
    expect(extractMentions(html)).toEqual([]);
  });

  it('порядок атрибутов значения не имеет — его задаёт редактор', () => {
    const html = '<span data-id="9" data-mention="user" data-label="x">@ivanov</span>';
    expect(extractMentions(html)).toEqual([{ kind: 'user', id: 9, label: '@ivanov' }]);
  });

  it('без упоминаний — пустой список', () => {
    expect(extractMentions('<p>просто текст</p>')).toEqual([]);
  });
});

describe('простой текст из HTML', () => {
  it('абзацы и списки не слипаются', () => {
    const text = htmlToPlainText('<p>Первый</p><p>Второй</p><ul><li>раз</li><li>два</li></ul>');
    expect(text).toBe('Первый\nВторой\nраз\nдва');
  });

  it('переносы строк сохраняются', () => {
    expect(htmlToPlainText('<p>строка<br>вторая</p>')).toBe('строка\nвторая');
  });

  it('спецсимволы возвращаются к обычному виду', () => {
    expect(htmlToPlainText('<p>&quot;Ромашка&quot; &amp; Ко &lt;тест&gt;</p>')).toBe('"Ромашка" & Ко <тест>');
  });

  it('текст упоминания остаётся в простом тексте — по нему ищут', () => {
    const text = htmlToPlainText('<p>Прошу <span data-mention="user" data-id="7">@petrov</span> глянуть</p>');
    expect(text).toBe('Прошу @petrov глянуть');
  });
});
