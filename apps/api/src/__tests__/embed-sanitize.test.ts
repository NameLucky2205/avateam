/**
 * Встроенный документ переживает очистку, а чужой iframe — нет.
 *
 * Рамку рисует браузер, в базе остаётся ссылка. Если очистка съест <figure>,
 * вставленный документ исчезнет при сохранении; если пропустит <iframe> —
 * в страницу попадёт чужой код. Проверяем обе стороны.
 */
import { describe, test, expect } from 'vitest';
import { sanitizePageHtml } from '../record-page/model.js';

describe('sanitizePageHtml и встроенные документы', () => {
  test('ссылка на документ в figure сохраняется вместе с пометкой', () => {
    const html = '<figure data-embed="google-doc">'
      + '<a href="https://docs.google.com/document/d/ID/edit">Google Документ</a></figure>';
    const out = sanitizePageHtml(html);
    expect(out).toContain('data-embed="google-doc"');
    expect(out).toContain('https://docs.google.com/document/d/ID/edit');
  });

  test('чужой iframe вырезается', () => {
    const out = sanitizePageHtml('<figure data-embed="figma"><iframe src="https://evil.example/x"></iframe></figure>');
    expect(out).not.toContain('<iframe');
    expect(out).not.toContain('evil.example');
  });

  test('скрипт внутри рамки тоже не проходит', () => {
    const out = sanitizePageHtml('<figure data-embed="figma"><script>alert(1)</script></figure>');
    expect(out).not.toContain('alert(1)');
  });
});
