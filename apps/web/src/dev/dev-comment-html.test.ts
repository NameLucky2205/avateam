// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  buildCommentHtmlWithImages,
  commentImageUrls,
  fileKeyFromUrl,
  isOwnCommentImageUrl,
  renderDevCommentHtml,
} from './dev-comment-html';

const SHA = 'a'.repeat(64);
const SHA2 = 'b'.repeat(64);

describe('dev-comment-html: скриншоты комментариев без 401 и XSS', () => {
  it('пропускает только собственные защищённые пути и отвергает внешние / javascript / data', () => {
    expect(isOwnCommentImageUrl(`/api/files/${SHA}`)).toBe(true);
    expect(isOwnCommentImageUrl('/api/records/10/files/shot.png')).toBe(true);
    expect(isOwnCommentImageUrl('/api/attachments/42/download')).toBe(true);
    expect(isOwnCommentImageUrl('https://evil.example/pixel.png')).toBe(false);
    expect(isOwnCommentImageUrl('//evil.example/pixel.png')).toBe(false);
    expect(isOwnCommentImageUrl('data:image/png;base64,AAAA')).toBe(false);
    expect(isOwnCommentImageUrl('javascript:alert(1)')).toBe(false);
    expect(isOwnCommentImageUrl('/api/attachments/42/../secret')).toBe(false);
    expect(fileKeyFromUrl(`/api/files/${SHA}`)).toBe(SHA);
    expect(fileKeyFromUrl('/api/attachments/42/download')).toBeNull();
  });

  it('достаёт уникальные внутренние URL картинок из HTML комментария', () => {
    const html = `<p>Смотри:</p><p><img src="/api/files/${SHA}" alt="1"><img src="/api/files/${SHA}"><img src="https://evil.test/x.png"><img src="/api/files/${SHA2}"></p>`;
    expect(commentImageUrls(html)).toEqual([`/api/files/${SHA}`, `/api/files/${SHA2}`]);
  });

  it('до загрузки blob не оставляет сырой src="/api/files/..." (0 запросов 401), а после гидратации подставляет blob:', () => {
    const html = `<p>Снимок экрана</p><p><img src="/api/files/${SHA}" alt="screen.png"></p>`;

    const pending = renderDevCommentHtml(html, {});
    expect(pending).not.toContain(`/api/files/${SHA}`);
    expect(pending).not.toContain('<img');
    expect(pending).toContain('data-comment-img-loading="true"');

    const ready = renderDevCommentHtml(html, { [`/api/files/${SHA}`]: 'blob:http://localhost/shot-1' });
    expect(ready).toContain('<img');
    expect(ready).toContain('src="blob:http://localhost/shot-1"');
    expect(ready).toContain('alt="screen.png"');
    expect(ready).not.toContain(`/api/files/${SHA}`);
  });

  it('вырезает внешние картинки и XSS, сохраняя безопасную разметку', () => {
    const dirty = `<p onclick="alert(1)">Текст</p><script>alert(1)</script><img src="https://evil.test/p.gif" onerror="alert(1)"><img src="javascript:alert(1)">`;
    const clean = renderDevCommentHtml(dirty, {});
    expect(clean).toContain('<p>Текст</p>');
    expect(clean).not.toContain('script');
    expect(clean).not.toContain('onclick');
    expect(clean).not.toContain('onerror');
    expect(clean).not.toContain('<img');
  });

  it('экранирует текст и alt при сборке HTML комментария со скриншотами', () => {
    const html = buildCommentHtmlWithImages('Строка <1>\nСтрока "2"', [
      { url: `/api/files/${SHA}`, name: 'shot "x".png' },
    ]);
    expect(html).toContain('<p>Строка &lt;1&gt;<br>Строка "2"</p>');
    expect(html).toContain(`<img src="/api/files/${SHA}" alt="shot &quot;x&quot;.png">`);
  });
});
