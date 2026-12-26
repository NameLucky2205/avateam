import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// DS v3 · шаг 2 — шкала шрифтов в index.css совпадает с tokens.v2.json (Figma «Типографика» 148:6).
const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, 'index.css'), 'utf8');
type TextToken = { fontSize: string; lineHeight: string; fontWeight: number; letterSpacing?: string; fontFeature?: string };
const tokens = JSON.parse(readFileSync(join(here, '../../../docs/design/v2/tokens.v2.json'), 'utf8')) as {
  semantic: { text: Record<string, { $value: TextToken }> };
};

function prop(name: string): string | undefined {
  const m = css.match(new RegExp(`^\\s*${name}\\s*:\\s*([^;]+);`, 'm'));
  return m?.[1]?.trim();
}

describe('DS v3 · типографика', () => {
  const text = tokens.semantic.text;

  it('есть новые стили title-xl, numeric-lg, micro и display 40/48 Semi Bold', () => {
    expect(text['title-xl']?.$value).toMatchObject({ fontSize: '32px', lineHeight: '40px', fontWeight: 600 });
    expect(text['numeric-lg']?.$value).toMatchObject({ fontSize: '24px', lineHeight: '32px', fontWeight: 600, fontFeature: 'tnum' });
    expect(text.micro?.$value).toMatchObject({ fontSize: '12px', lineHeight: '14px', fontWeight: 500 });
    expect(text.display?.$value).toMatchObject({ fontSize: '40px', lineHeight: '48px', fontWeight: 600 });
  });

  it('каждый стиль JSON объявлен в index.css теми же значениями', () => {
    for (const [name, { $value: v }] of Object.entries(text)) {
      expect(prop(`--text-size-${name}`), name).toBe(v.fontSize);
      expect(prop(`--leading-${name}`), name).toBe(v.lineHeight);
      expect(prop(`--font-weight-${name}`), name).toBe(String(v.fontWeight));
      expect(prop(`--tracking-${name}`), name).toBe(v.letterSpacing);
      expect(prop(`--font-feature-${name}`), name).toBe(v.fontFeature);
    }
  });

  it('Inter подключён self-host, body берёт --ds-font-sans без смены размера', () => {
    expect(css).toMatch(/@import "@fontsource-variable\/inter";/);
    expect(prop('--ds-font-sans')).toMatch(/^"Inter Variable", Inter,/);
    const body = css.slice(css.indexOf('  body {'), css.indexOf('}', css.indexOf('  body {')));
    expect(body).toMatch(/font-family: var\(--ds-font-sans\);/);
    expect(body).toMatch(/font-size: 13px;/);
    expect(body).toMatch(/line-height: 1\.45;/);
  });

  it('подсказки полей на шаг мельче (12px, не крупнее поля и не мельче 11px)', () => {
    expect(prop('--ds-type-placeholder')).toBe('12px');
    expect(css).toMatch(/input::placeholder,\s*textarea::placeholder \{\s*font-size: min\(1em, var\(--ds-type-placeholder\)\);/);
  });
});
