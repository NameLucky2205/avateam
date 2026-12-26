import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { mailBrandFooterHtml, mailBrandHeaderHtml } from '@avateam/shared';
import { brandLogoCid, inlineMailImages } from './mail-brand.js';

// Прозрачная картинка 1×1 — синтетический PNG для тестов встраивания.
const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const ORIGIN = 'https://erp.example.com';

let logoDir = '';
let savedAppUrl: string | undefined;
let savedBrandsDir: string | undefined;

beforeAll(() => {
  savedAppUrl = process.env.APP_PUBLIC_URL;
  savedBrandsDir = process.env.MAIL_BRANDS_DIR;
  logoDir = mkdtempSync(join(tmpdir(), 'mail-brands-test-'));
  const png = Buffer.from(PIXEL, 'base64');
  writeFileSync(join(logoDir, 'primary.png'), png);
  writeFileSync(join(logoDir, 'secondary.png'), png);
  process.env.APP_PUBLIC_URL = ORIGIN;
  process.env.MAIL_BRANDS_DIR = logoDir;
});

afterAll(() => {
  if (savedAppUrl === undefined) delete process.env.APP_PUBLIC_URL; else process.env.APP_PUBLIC_URL = savedAppUrl;
  if (savedBrandsDir === undefined) delete process.env.MAIL_BRANDS_DIR; else process.env.MAIL_BRANDS_DIR = savedBrandsDir;
  if (logoDir) rmSync(logoDir, { recursive: true, force: true });
});

describe('inlineMailImages: фирменные логотипы', () => {
  it('логотип шапки и подвала уходит одним встроенным PNG', () => {
    const html = `${mailBrandHeaderHtml('secondary', ORIGIN)}<p>Текст</p>${mailBrandFooterHtml('secondary', ORIGIN)}`;
    const out = inlineMailImages(html);
    expect(out.html).not.toContain('/mail-brands/');
    expect(out.html.match(new RegExp(`src="cid:${brandLogoCid('secondary')}"`, 'g'))).toHaveLength(2);
    expect(out.attachments).toHaveLength(1);
    expect(out.attachments[0]).toMatchObject({ cid: brandLogoCid('secondary'), contentType: 'image/png' });
    expect((out.attachments[0]!.content as Buffer).subarray(1, 4).toString()).toBe('PNG');
  });

  it('удалённый человеком логотип не прикладывается', () => {
    const out = inlineMailImages('<p>Текст без шапки</p>');
    expect(out).toEqual({ html: '<p>Текст без шапки</p>', attachments: [] });
  });

  it('чужой хост и локальный стенд не подменяются фирменным логотипом', () => {
    const out = inlineMailImages('<img src="http://localhost:5173/mail-brands/primary.png"><img src="https://example.com/a.png">');
    expect(out.html).toContain('http://localhost:5173/mail-brands/primary.png');
    expect(out.html).toContain('https://example.com/a.png');
    expect(out.attachments).toHaveLength(0);
  });

  it('отсутствующий файл логотипа не ломает отправку письма', () => {
    const prev = process.env.MAIL_BRANDS_DIR;
    process.env.MAIL_BRANDS_DIR = join(logoDir, 'missing');
    try {
      const html = mailBrandHeaderHtml('primary', ORIGIN);
      const out = inlineMailImages(html);
      expect(out.html).toBe(html);
      expect(out.attachments).toHaveLength(0);
    } finally {
      process.env.MAIL_BRANDS_DIR = prev;
    }
  });
});

describe('inlineMailImages: data:-картинки', () => {
  it('data:-картинка становится встроенным вложением', () => {
    const out = inlineMailImages(`<p>x</p><img src="data:image/png;base64,${PIXEL}" width="120">`);
    expect(out.html).not.toContain('data:');
    expect(out.attachments).toHaveLength(1);
    expect(out.html).toContain(`src="cid:${out.attachments[0]!.cid}"`);
    expect(out.attachments[0]!.contentType).toBe('image/png');
  });

  it('одинаковые картинки уходят одним вложением', () => {
    const img = `<img src='data:image/png;base64,${PIXEL}'>`;
    expect(inlineMailImages(img + img).attachments).toHaveLength(1);
  });

  it('подпись с data:-логотипом и фирменный подвал — оба вложения', () => {
    const out = inlineMailImages(`<img src="data:image/png;base64,${PIXEL}">${mailBrandFooterHtml('primary', ORIGIN)}`);
    expect(out.attachments.map((a) => a.cid)).toEqual([expect.stringMatching(/^img-/), brandLogoCid('primary')]);
  });
});

it('SVG не уходит молча неподдерживаемой картинкой', () => {
  expect(() => inlineMailImages('<img src="data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=">'))
    .toThrow('SVG-логотип нельзя отправить');
});

it('чужой логотип с совпадающим путём сохраняет адрес', () => {
  const html = '<img src="https://external.example/mail-brands/primary.png">';
  expect(inlineMailImages(html)).toEqual({ html, attachments: [] });
});
