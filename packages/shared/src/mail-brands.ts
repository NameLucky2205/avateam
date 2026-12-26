/**
 * Фирменное оформление писем: шапка с логотипом и подвал с контактами.
 *
 * Письма уходили без фирменного стиля — подпись ящика в лучшем случае давала
 * имя и строку текста, логотипа не было. Оформление выбирают в окне письма
 * (у ящика есть значение по умолчанию), и шапка с подвалом вставляются прямо
 * в текст письма обычной разметкой: их можно поправить или удалить, как
 * любой текст (просьба владельца 22.10.2026). Блоки помечены data-mail-brand —
 * по пометке окно письма меняет оформление на другое.
 *
 * Логотипы — apps/web/public/mail-brands/<key>.png (360 px по ширине, в письме
 * показываются вдвое меньше — чёткие на Retina). В тексте они стоят полным
 * адресом, при отправке становятся встроенными картинками (cid:) —
 * apps/api/src/email/mail-brand.ts.
 */

import { i18n, t } from './i18n/core.js';

export const MAIL_BRAND_KEYS = ['primary', 'secondary'] as const;
export type MailBrandKey = (typeof MAIL_BRAND_KEYS)[number];

export interface MailBrand {
  key: MailBrandKey;
  /** Как бренд называется в выборе оформления. */
  name: string;
  /** Строка под логотипом в подвале. */
  tagline: string;
  /** Фирменный цвет: полоса под шапкой и ссылки подвала. */
  color: string;
  site: string;
  siteLabel: string;
  phone: string;
  /** tel:-ссылка телефона — цифры с плюсом. */
  phoneHref: string;
  /** Юрлицо и город — последняя строка подвала. */
  legal: string;
  /** Запись в реестре российского ПО — ссылкой в конце подвала. */
  registry: { label: string; url: string } | null;
  /** Размер логотипа в шапке, px (картинка вдвое крупнее). */
  logoWidth: number;
  logoHeight: number;
  /** Размер логотипа в подвале, под подписью, px — та же картинка мельче. */
  footerLogoWidth: number;
  footerLogoHeight: number;
}

const DEFAULT_MAIL_BRANDS: Readonly<Record<MailBrandKey, MailBrand>> = Object.freeze({
  primary: Object.freeze({
    key: 'primary',
    name: i18n('Основной бренд'),
    tagline: i18n('Корпоративное оформление писем'),
    color: '#142dc8',
    site: 'https://example.com',
    siteLabel: 'example.com',
    phone: '+7 (000) 000-00-00',
    phoneHref: '+70000000000',
    legal: i18n('ООО «Организация»'),
    registry: null,
    logoWidth: 180,
    logoHeight: 44,
    footerLogoWidth: 120,
    footerLogoHeight: 29,
  }),
  secondary: Object.freeze({
    key: 'secondary',
    name: i18n('Продуктовый бренд'),
    tagline: i18n('Продуктовое оформление писем'),
    color: '#5865f2',
    site: 'https://product.example.com',
    siteLabel: 'product.example.com',
    phone: '+7 (000) 000-00-00',
    phoneHref: '+70000000000',
    legal: i18n('ООО «Организация»'),
    registry: null,
    logoWidth: 180,
    logoHeight: 34,
    footerLogoWidth: 120,
    footerLogoHeight: 23,
  }),
});

function readMailBrandsEnv(name: string): string | undefined {
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  const raw = proc?.env?.[name];
  return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined;
}

function mergeBrand(base: MailBrand, patch: unknown): MailBrand {
  if (!patch || typeof patch !== 'object') return base;
  const p = patch as Record<string, unknown>;
  const str = (k: keyof MailBrand): string =>
    typeof p[k] === 'string' && (p[k] as string).trim() ? (p[k] as string).trim() : (base[k] as string);
  const num = (k: keyof MailBrand): number =>
    typeof p[k] === 'number' && Number.isFinite(p[k]) && (p[k] as number) > 0 ? (p[k] as number) : (base[k] as number);
  let registry = base.registry;
  if (p.registry === null) {
    registry = null;
  } else if (p.registry && typeof p.registry === 'object') {
    const r = p.registry as Record<string, unknown>;
    if (typeof r.label === 'string' && typeof r.url === 'string' && r.label.trim() && r.url.trim()) {
      registry = { label: r.label.trim(), url: r.url.trim() };
    }
  }
  return Object.freeze({
    key: base.key,
    name: str('name'),
    tagline: str('tagline'),
    color: str('color'),
    site: str('site'),
    siteLabel: str('siteLabel'),
    phone: str('phone'),
    phoneHref: str('phoneHref'),
    legal: str('legal'),
    registry,
    logoWidth: num('logoWidth'),
    logoHeight: num('logoHeight'),
    footerLogoWidth: num('footerLogoWidth'),
    footerLogoHeight: num('footerLogoHeight'),
  });
}

/**
 * Конфигурация брендов писем: нейтральные значения по умолчанию или
 * переопределение через переменную окружения MAIL_BRANDS_JSON.
 */
export function resolveMailBrands(
  rawJson: string | undefined = readMailBrandsEnv('MAIL_BRANDS_JSON'),
): Readonly<Record<MailBrandKey, MailBrand>> {
  if (!rawJson) return DEFAULT_MAIL_BRANDS;
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return DEFAULT_MAIL_BRANDS;
    return Object.freeze({
      primary: mergeBrand(DEFAULT_MAIL_BRANDS.primary, parsed.primary),
      secondary: mergeBrand(DEFAULT_MAIL_BRANDS.secondary, parsed.secondary),
    });
  } catch {
    return DEFAULT_MAIL_BRANDS;
  }
}

export const MAIL_BRANDS: Readonly<Record<MailBrandKey, MailBrand>> = resolveMailBrands();

export function isMailBrandKey(value: unknown): value is MailBrandKey {
  return typeof value === 'string' && (MAIL_BRAND_KEYS as readonly string[]).includes(value);
}

/** Путь логотипа в статике веб-приложения (nginx отдаёт apps/web/public). */
export function mailBrandLogoPath(key: MailBrandKey): string {
  return `/mail-brands/${key}.png`;
}

/** Пометка блоков оформления в тексте письма: header | footer. */
export const MAIL_BRAND_BLOCK_ATTR = 'data-mail-brand';

/** Адрес логотипа в тексте письма — /mail-brands/<key>.png? на любом хосте приложения. */
export const MAIL_BRAND_LOGO_URL_RE = /^https?:\/\/[^/\s"'<>]+\/mail-brands\/(primary|secondary)\.png$/i;

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * Шапка письма: логотип со ссылкой на сайт и фирменная полоса. Вёрстка —
 * встроенными стилями: внешние стили почтовые клиенты не читают.
 */
export function mailBrandHeaderHtml(
  key: MailBrandKey,
  origin: string,
  brands: Readonly<Record<MailBrandKey, MailBrand>> = resolveMailBrands(),
): string {
  const b = brands[key];
  const logo = `${origin}${mailBrandLogoPath(key)}`;
  const name = t(b.name);
  return `<div ${MAIL_BRAND_BLOCK_ATTR}="header" style="padding:0 0 12px 0;margin:0 0 16px 0;border-bottom:3px solid ${esc(b.color)};">`
    + `<a href="${esc(b.site)}"><img src="${esc(logo)}" width="${b.logoWidth}" height="${b.logoHeight}" alt="${esc(name)}" style="display:block;border:0;"></a>`
    + '</div>';
}

/** Подвал письма — после подписи: логотип, чем занимается бренд, контакты, юрлицо. */
export function mailBrandFooterHtml(
  key: MailBrandKey,
  origin: string,
  brands: Readonly<Record<MailBrandKey, MailBrand>> = resolveMailBrands(),
): string {
  const b = brands[key];
  const logo = `${origin}${mailBrandLogoPath(key)}`;
  const link = `color:${esc(b.color)};text-decoration:none;`;
  const name = t(b.name);
  const tagline = t(b.tagline);
  const legal = t(b.legal);
  const registry = b.registry
    ? ` · <a href="${esc(b.registry.url)}" style="${link}">${esc(b.registry.label)}</a>`
    : '';
  return `<div ${MAIL_BRAND_BLOCK_ATTR}="footer" style="margin:22px 0 0 0;padding:12px 0 0 0;border-top:1px solid #e5e7eb;font-size:12px;line-height:1.6;color:#6b7280;">`
    + `<a href="${esc(b.site)}"><img src="${esc(logo)}" width="${b.footerLogoWidth}" height="${b.footerLogoHeight}" alt="${esc(name)}" style="display:block;border:0;margin:0 0 8px 0;"></a>`
    + `<b style="color:${esc(b.color)};">${esc(name)}</b> — ${esc(tagline)}<br>`
    + `<a href="${esc(b.site)}" style="${link}">${esc(b.siteLabel)}</a> · <a href="tel:${esc(b.phoneHref)}" style="${link}">${esc(b.phone)}</a><br>`
    + `${esc(legal)}${registry}`
    + '</div>';
}
