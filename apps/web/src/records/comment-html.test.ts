// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { sanitizeCommentHtml } from './comment-html';

describe('показ ссылок и очистка HTML в ленте ERP', () => {
  it('сохраняет безопасную ссылку на коммит и код коммита', () => {
    const html = sanitizeCommentHtml('<p>Исправлено: <a href="https://git.example.com/org/product/-/commit/abc123"><code>abc123</code></a></p>');
    expect(html).toBe('<p>Исправлено: <a href="https://git.example.com/org/product/-/commit/abc123"><code>abc123</code></a></p>');
  });
  it('исправление URL не отключает очистку XSS', () => {
    const html = sanitizeCommentHtml('<p onclick="alert(1)">Текст</p><script>alert(1)</script><a href="javascript:alert(1)">ссылка</a>');
    expect(html).not.toContain('onclick');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('javascript:');
  });

  it('пропускает безопасные img со скриншотами из /api/files/, /api/records/, /api/attachments/ и blob:', () => {
    const html = sanitizeCommentHtml(
      '<p>'
      + '<img src="/api/files/abc123" alt="Скрин" class="rounded" />'
      + '<img src="/api/records/10/attachments/5" alt="Вложение" />'
      + '<img src="/api/attachments/7/content" alt="Картинка" />'
      + '<img src="blob:https://erp.local/1111-2222" alt="Локальный" />'
      + '</p>',
    );
    expect(html).toContain('src="/api/files/abc123"');
    expect(html).toContain('alt="Скрин"');
    expect(html).not.toContain('class="rounded"');
    expect(html).toContain('src="/api/records/10/attachments/5"');
    expect(html).toContain('src="/api/attachments/7/content"');
    expect(html).toContain('src="blob:https://erp.local/1111-2222"');
  });

  it('вырезает внешние, data:, javascript: и path-traversal img, а также обработчики событий', () => {
    const html = sanitizeCommentHtml(
      '<p>'
      + '<img src="https://evil.example/pixel.png" alt="tracker" />'
      + '<img src="//evil.example/pixel.png" />'
      + '<img src="data:image/svg+xml,<svg onload=alert(1)>" />'
      + '<img src="javascript:alert(1)" />'
      + '<img src="/api/files/../secret" />'
      + '<img src="/api/files/ok.png" onerror="alert(1)" />'
      + '<a href="blob:https://erp.local/evil">ссылка</a>'
      + '</p>',
    );
    expect(html).not.toContain('evil.example');
    expect(html).not.toContain('data:');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('../secret');
    expect(html).not.toContain('onerror');
    expect(html).not.toContain('href="blob:');
    expect(html).toContain('src="/api/files/ok.png"');
  });

  it('принудительно переводит <input> в disabled checkbox и вырезает произвольные class-оверлеи', () => {
    const html = sanitizeCommentHtml(
      '<div class="fixed inset-0 z-50 bg-black">'
      + '<input type="text" value="phish" />'
      + '<input type="password" />'
      + '<input type="checkbox" checked />'
      + '</div>',
    );
    expect(html).not.toContain('fixed inset-0');
    expect(html).not.toContain('class=');
    expect(html).not.toContain('type="text"');
    expect(html).not.toContain('type="password"');
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const inputs = [...doc.querySelectorAll('input')];
    expect(inputs).toHaveLength(3);
    for (const inp of inputs) {
      expect(inp.getAttribute('type')).toBe('checkbox');
      expect(inp.getAttribute('disabled')).toBe('disabled');
    }
  });
});
