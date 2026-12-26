// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { withMailBrand } from './mail-brand-blocks';
import { sanitizeHtml } from './rich-text';

const ORIGIN = 'https://erp.example.com';
const brandBlocks = (html: string): string[] =>
  Array.from(new DOMParser().parseFromString(html, 'text/html').querySelectorAll('[data-mail-brand]'))
    .map((el) => el.getAttribute('data-mail-brand') ?? '');

describe('оформление в тексте письма', () => {
  it('шапка сверху, подвал после подписи', () => {
    const html = withMailBrand('<p>Текст</p><div>Иван Петров</div>', 'secondary', ORIGIN);
    expect(brandBlocks(html)).toEqual(['header', 'footer']);
    expect(html.indexOf('Иван Петров')).toBeLessThan(html.indexOf('data-mail-brand="footer"'));
    expect(html).toContain(`${ORIGIN}/mail-brands/secondary.png`);
  });

  it('смена оформления заменяет блоки, а не добавляет вторые', () => {
    const primary = withMailBrand('<p>Текст</p>', 'primary', ORIGIN);
    const secondary = withMailBrand(primary, 'secondary', ORIGIN);
    expect(brandBlocks(secondary)).toEqual(['header', 'footer']);
    expect(secondary).not.toContain('primary.png');
    expect(secondary).toContain('<p>Текст</p>');
  });

  it('«Без оформления» убирает блоки и оставляет текст', () => {
    const html = withMailBrand(withMailBrand('<p>Текст</p>', 'primary', ORIGIN), null, ORIGIN);
    expect(html).toBe('<p>Текст</p>');
  });

  it('в ответе подвал — под подписью, перед цитатой', () => {
    const body = '<p><br></p><div>Подпись</div><p><br></p><blockquote><p>Исходное письмо</p></blockquote>';
    const html = withMailBrand(body, 'primary', ORIGIN);
    expect(html.indexOf('data-mail-brand="footer"')).toBeGreaterThan(html.indexOf('Подпись'));
    expect(html.indexOf('data-mail-brand="footer"')).toBeLessThan(html.indexOf('<blockquote'));
  });

  it('в пересылке подвал — перед строкой «Пересылаемое сообщение»', () => {
    const body = '<div>Подпись</div><p>----- Пересылаемое сообщение -----</p><blockquote><p>x</p></blockquote>';
    const html = withMailBrand(body, 'primary', ORIGIN);
    expect(html.indexOf('data-mail-brand="footer"')).toBeLessThan(html.indexOf('Пересылаемое'));
  });

  // Настоящий ответ (MailComposer.buildInitialBody): над цитатой — строка «… писал(а):».
  // Подвал вставал между ней и цитатой — внутрь чужого письма (снимок владельца 05.11.2026).
  it('в ответе подвал — над строкой «… писал(а):», а не между ней и цитатой', () => {
    const body = '<p><br></p><div class="mail-signature">Подпись</div><p><br></p>'
      + '<p class="mail-quote-header">Партнёр &lt;partner@example.com&gt; писал(а):</p>'
      + '<blockquote><p>Исходное письмо</p></blockquote>';
    const html = withMailBrand(body, 'primary', ORIGIN);
    expect(html.indexOf('data-mail-brand="footer"')).toBeGreaterThan(html.indexOf('Подпись'));
    expect(html.indexOf('data-mail-brand="footer"')).toBeLessThan(html.indexOf('писал(а):'));
  });

  it('в сохранённом черновике строка «писал(а):» без служебного класса — подвал всё равно над ней', () => {
    const body = '<div>Подпись</div><p><br></p><p>Партнёр &lt;p@example.com&gt; писал(а):</p>'
      + '<blockquote><p>x</p></blockquote>';
    const html = withMailBrand(body, 'primary', ORIGIN);
    expect(html.indexOf('data-mail-brand="footer"')).toBeLessThan(html.indexOf('писал(а):'));
  });

  it('в настоящей пересылке подвал — над «Пересылаемое сообщение» и строкой «писал(а):»', () => {
    const body = '<div>Подпись</div><p><br></p>'
      + '<p class="mail-quote-header">----- Пересылаемое сообщение -----</p>'
      + '<p class="mail-quote-header">Фонд &lt;f@example.com&gt; писал(а):</p><blockquote><p>x</p></blockquote>';
    const html = withMailBrand(body, 'primary', ORIGIN);
    expect(html.indexOf('data-mail-brand="footer"')).toBeGreaterThan(html.indexOf('Подпись'));
    expect(html.indexOf('data-mail-brand="footer"')).toBeLessThan(html.indexOf('Пересылаемое'));
  });

  it('блоки и логотип переживают очистку разметки при сохранении', () => {
    // DOMPurify под happy-dom теряет обёртку ПЕРВОГО элемента (даже <p>x</p> → x);
    // в браузере шапка с пометкой сохраняется (проверено 22.10.2026). Поэтому
    // впереди — служебный абзац.
    const clean = sanitizeHtml(`<p>.</p>${withMailBrand('<p>Текст</p>', 'secondary', ORIGIN)}`);
    expect(brandBlocks(clean)).toEqual(['header', 'footer']);
    expect(clean).toContain(`src="${ORIGIN}/mail-brands/secondary.png"`);
    expect(clean).toContain('https://product.example.com');
  });

  it('удалённый человеком логотип при смене оформления не мешает', () => {
    const edited = withMailBrand('<p>Текст</p>', 'primary', ORIGIN).replace(/<img[^>]*>/g, '');
    const html = withMailBrand(edited, 'secondary', ORIGIN);
    expect(brandBlocks(html)).toEqual(['header', 'footer']);
  });
});
