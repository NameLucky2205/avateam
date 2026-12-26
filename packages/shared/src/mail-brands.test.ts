import { describe, it, expect } from 'vitest';
import {
  MAIL_BRANDS, MAIL_BRAND_KEYS, MAIL_BRAND_LOGO_URL_RE, isMailBrandKey,
  mailBrandFooterHtml, mailBrandHeaderHtml, mailBrandLogoPath, resolveMailBrands,
} from './mail-brands';

const ORIGIN = 'https://erp.example.com';

describe('фирменное оформление писем', () => {
  it('известны ключи брендов писем и отсекаются неизвестные', () => {
    expect([...MAIL_BRAND_KEYS]).toEqual(['primary', 'secondary']);
    expect(isMailBrandKey('primary')).toBe(true);
    expect(isMailBrandKey('secondary')).toBe(true);
    expect(isMailBrandKey('orange')).toBe(false);
    expect(isMailBrandKey(null)).toBe(false);
  });

  it('у каждого бренда логотип, сайт и телефон', () => {
    for (const key of MAIL_BRAND_KEYS) {
      const b = MAIL_BRANDS[key];
      expect(b.key).toBe(key);
      expect(mailBrandLogoPath(key)).toBe(`/mail-brands/${key}.png`);
      expect(MAIL_BRAND_LOGO_URL_RE.exec(`${ORIGIN}${mailBrandLogoPath(key)}`)?.[1]).toBe(key);
      expect(b.site).toMatch(/^https:\/\//);
      expect(b.phoneHref).toMatch(/^\+\d{11}$/);
    }
  });

  it('шапка — помеченный блок с логотипом полным адресом', () => {
    const html = mailBrandHeaderHtml('primary', ORIGIN);
    expect(html).toContain('data-mail-brand="header"');
    expect(html).toContain(`src="${ORIGIN}/mail-brands/primary.png"`);
  });

  it('подвал по умолчанию — логотип, описание и контакты без хардкода внешних реестров', () => {
    const html = mailBrandFooterHtml('primary', ORIGIN);
    expect(html).toContain('data-mail-brand="footer"');
    expect(html).toContain('/mail-brands/primary.png');
    expect(html).toContain('Корпоративное оформление писем');
    expect(html).toContain('example.com');
    expect(html).not.toContain('reestr');
  });

  it('resolveMailBrands переопределяет поля и ссылку реестра из MAIL_BRANDS_JSON', () => {
    const custom = resolveMailBrands(JSON.stringify({
      secondary: {
        name: 'Acme Suite',
        site: 'https://acme.example.com',
        siteLabel: 'acme.example.com',
        registry: { label: 'в реестре ПО', url: 'https://registry.example.com/123/' },
      },
    }));
    const footer = mailBrandFooterHtml('secondary', ORIGIN, custom);
    expect(footer).toContain('Acme Suite');
    expect(footer).toContain('acme.example.com');
    expect(footer).toMatch(
      /<a href="https:\/\/registry\.example\.com\/123\/"[^>]*>в реестре ПО<\/a>/,
    );
  });
});
