/**
 * Картинки письма к отправке: фирменные логотипы и data:-картинки → встроенные (cid:).
 *
 * Фирменное оформление (packages/shared/src/mail-brands.ts) окно письма
 * вставляет прямо в текст — его можно поправить или удалить. Логотип в тексте
 * стоит полным адресом …/mail-brands/<key>.png: так его видно в редакторе. При
 * отправке такой адрес заменяем встроенной картинкой — ссылку на сайт почтовые
 * клиенты прячут до «Показать картинки».
 *
 * data:-картинки (логотип в подписи ящика) Gmail и Outlook вырезают совсем —
 * их тоже отправляем встроенными: в черновике 4942 (21.10.2026) логотип
 * подписи был data:-картинкой и до получателя не дошёл бы.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAIL_BRAND_LOGO_URL_RE, type MailBrandKey } from '@avateam/shared';
import type { MailAttachmentOpts } from './provider.js';

/** Логотипы лежат в статике веб-приложения или каталоге MAIL_BRANDS_DIR. */
const DEFAULT_LOGO_DIR = fileURLToPath(new URL('../../../web/public/mail-brands/', import.meta.url));
const logoCache = new Map<string, Buffer>();

function logoFilePath(key: MailBrandKey): string {
  const dir = (process.env.MAIL_BRANDS_DIR || '').trim() || DEFAULT_LOGO_DIR;
  return join(dir, `${key}.png`);
}

function brandLogo(key: MailBrandKey): Buffer | null {
  const file = logoFilePath(key);
  const cached = logoCache.get(file);
  if (cached) return cached;
  try {
    const content = readFileSync(file);
    logoCache.set(file, content);
    return content;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

export function brandLogoCid(key: MailBrandKey): string {
  return `brand-logo-${key}@avateam`;
}

/** src картинки в теге <img …>: префикс до значения, кавычка, значение. */
const IMG_SRC_RE = /(<img\b[^>]*?\bsrc\s*=\s*)(["'])([^"']*)\2/gi;
const DATA_IMAGE_RE = /^data:(image\/(?:png|jpe?g|gif|webp));base64,([A-Za-z0-9+/=\s]+)$/i;

export interface InlinedHtml {
  html: string;
  /** Встроенные картинки, на которые теперь ссылается html (cid:). */
  attachments: MailAttachmentOpts[];
}

/**
 * Фирменные логотипы и data:-картинки → встроенные вложения. Одна и та же
 * картинка (логотип в шапке и в подвале, подпись в цитате и в новой подписи)
 * уходит одним вложением. Прочие адреса не трогаем.
 */
export function assertMailImageFormats(html: string): void {
  if (/<img\b[^>]*\bsrc\s*=\s*["']data:image\/svg\+xml[;,]/i.test(html)) {
    throw Object.assign(new Error('SVG-логотип нельзя отправить: выберите его заново в редакторе подписи (он станет PNG) или замените на PNG/JPEG'), { status: 400 });
  }
}

export function inlineMailImages(html: string): InlinedHtml {
  assertMailImageFormats(html);
  const byCid = new Map<string, MailAttachmentOpts>();
  const out = html.replace(IMG_SRC_RE, (whole, prefix: string, quote: string, src: string) => {
    const att = brandLogoAttachment(src.trim(), byCid) ?? dataImageAttachment(src.trim(), byCid);
    return att ? `${prefix}${quote}cid:${att.cid}${quote}` : whole;
  });
  return { html: out, attachments: [...byCid.values()] };
}

function brandLogoAttachment(src: string, byCid: Map<string, MailAttachmentOpts>): MailAttachmentOpts | null {
  const key = MAIL_BRAND_LOGO_URL_RE.exec(src)?.[1]?.toLowerCase() as MailBrandKey | undefined;
  if (!key) return null;
  // Путь чужой картинки в цитате может совпасть с нашим — проверяем origin.
  const configured = (process.env.APP_PUBLIC_URL || process.env.MAIL_OAUTH_REDIRECT_BASE || '').trim();
  if (!configured) return null;
  try {
    if (new URL(src).origin !== new URL(configured).origin) return null;
  } catch { return null; }
  const cid = brandLogoCid(key);
  const known = byCid.get(cid);
  if (known) return known;
  const content = brandLogo(key);
  if (!content) return null;
  const att = { filename: `${key}-logo.png`, content, contentType: 'image/png', cid };
  byCid.set(cid, att);
  return att;
}

function dataImageAttachment(src: string, byCid: Map<string, MailAttachmentOpts>): MailAttachmentOpts | null {
  const m = DATA_IMAGE_RE.exec(src);
  if (!m) return null;
  const mime = m[1]!.toLowerCase();
  const content = Buffer.from(m[2]!.replace(/\s+/g, ''), 'base64');
  const cid = `img-${createHash('sha1').update(content).digest('hex').slice(0, 16)}@avateam`;
  const known = byCid.get(cid);
  if (known) return known;
  const ext = mime.split('/')[1]!.replace('jpeg', 'jpg');
  const att = { filename: `image-${byCid.size + 1}.${ext}`, content, contentType: mime, cid };
  byCid.set(cid, att);
  return att;
}
