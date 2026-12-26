// Хелперы rich-text для модуля «Почта».
// Чистые функции без сайд-эффектов: безопасная санитизация HTML (DOMPurify),
// конвертация HTML → plain-text (для text-версии письма / превью / поиска),
// и цитирование исходного письма для ответа/пересылки.
// XSS-безопасность: единственная точка очистки входящего/исходящего HTML — sanitizeHtml.
// Никакого any в публичных сигнатурах.

import DOMPurify from 'dompurify';
import { MAIL_BRAND_LOGO_URL_RE } from '@avateam/shared';

// Разрешённый минимальный набор тегов для писем (форматирование, списки, ссылки,
// изображения — логотипы в подписи и картинки входящих писем).
const ALLOWED_TAGS: readonly string[] = [
  'b', 'i', 'u', 'em', 'strong', 's', 'strike',
  'p', 'br', 'div', 'span',
  'ul', 'ol', 'li',
  'a', 'blockquote',
  'h1', 'h2', 'h3', 'h4',
  'pre', 'code',
  'img',
  // Табличная вёрстка маркетинговых писем + legacy-теги почтовых рассылок.
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th',
  'hr', 'center', 'font', 'small', 'big',
];

// Разрешённые атрибуты. href — для ссылок; target/rel — безопасное открытие;
// style оставляем узко (только инлайн-форматирование от execCommand);
// src/alt/width/height — для изображений (протоколы src ограничены ниже).
const ALLOWED_ATTR: readonly string[] = [
  'href', 'target', 'rel', 'style', 'src', 'alt', 'width', 'height',
  // атрибуты табличной вёрстки писем и legacy <font>
  'align', 'valign', 'bgcolor', 'colspan', 'rowspan', 'cellpadding', 'cellspacing', 'border',
  'color', 'face', 'size',
];

// data:image/*;base64 — встраиваемые картинки (логотип в подписи). Скрипты в <img>
// не исполняются (в т.ч. в SVG внутри <img>), поэтому data-URI картинок безопасны.
const DATA_IMAGE_RE = /^data:image\/(?:png|jpe?g|gif|webp|svg\+xml);base64,[a-z0-9+/=\s]+$/i;

// Блочные теги, которые при HTML → plain должны давать перенос строки.
const BLOCK_TAGS_RE = /<\/(p|div|li|ul|ol|h[1-4]|blockquote|pre|tr)>/gi;

// Базовые HTML-сущности для декодирования при HTML → plain.
const ENTITY_MAP: Readonly<Record<string, string>> = {
  '&nbsp;': ' ',
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': '\'',
  '&apos;': '\'',
};

/**
 * Санитизация HTML через DOMPurify (единственная разрешённая точка очистки).
 * Разрешает базовое форматирование, списки и ссылки. Для всех ссылок
 * принудительно проставляет target=_blank и rel=noopener noreferrer.
 * Возвращает строку HTML, безопасную для вставки через v-html.
 */
export function sanitizeHtml(html: string | null | undefined): string {
  return cleanMailHtml(html, { remoteImages: true, cidImages: false }).html;
}

/** Как показывать картинки в теле читаемого письма. */
export interface MailBodyOptions {
  /** Грузить картинки с чужих серверов (http/https). */
  remoteImages: boolean;
  /** Оставить встроенные картинки (cid:) для подстановки из вложений. */
  cidImages: boolean;
}

export interface MailBodyResult {
  html: string;
  /** Сколько картинок с чужих серверов не загружено. */
  blockedRemote: number;
}

/**
 * Тело письма для чтения.
 *
 * Картинки с чужих серверов по умолчанию не грузим: по ним отправитель узнаёт,
 * что письмо открыли, когда и откуда (пиксели рассылок). Над письмом —
 * «Показать картинки». Встроенные картинки (cid:) остаются с пометкой
 * data-cid: их содержимое лежит во вложениях письма, подставляет его
 * компонент (аудит почты 16.10.2026, L3).
 */
export function sanitizeMailBody(html: string | null | undefined, opts: MailBodyOptions): MailBodyResult {
  return cleanMailHtml(html, opts);
}

function cleanMailHtml(html: string | null | undefined, opts: MailBodyOptions): MailBodyResult {
  if (!html) return { html: '', blockedRemote: 0 };
  // Вычищаем HTML-комментарии ДО санитизации: MSO-условные комментарии рассылок
  // (<!--[if mso]>…<![endif]-->) парсер режет частично, оставляя в тексте мусорные
  // «-->». Убираем комментарии целиком и осиротевшие остатки.
  const dirty = String(html)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!\[endif\][^>]*>/gi, '')
    .replace(/<!--/g, '')
    .replace(/-->/g, '')
    // те же остатки, но HTML-энкоженные (рассылки часто хранят их как текст)
    .replace(/&lt;!--/g, '')
    .replace(/--&gt;/g, '')
    .replace(/&lt;!\[endif\]&gt;/gi, '');
  if (!dirty.trim()) return { html: '', blockedRemote: 0 };

  const clean = DOMPurify.sanitize(dirty, {
    ALLOWED_TAGS: [...ALLOWED_TAGS],
    ALLOWED_ATTR: [...ALLOWED_ATTR],
    // Протоколы: https/mailto/tel + data:image/* (для встроенных картинок; прочие
    // data:-URI отфильтрует ходок ниже). javascript: остаётся запрещённым.
    // cid: — ссылка встроенной картинки на вложение того же письма; дальше её
    // либо снимает, либо помечает hardenLinksAndImages.
    ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|tel|data|cid):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i,
    ADD_ATTR: ['target', 'rel'],
    RETURN_TRUSTED_TYPE: false,
  });
  return hardenLinksAndImages(clean, opts);
}

/** Логотип фирменного оформления с нашего же адреса (mail-brands.ts). */
function isOwnBrandLogo(src: string): boolean {
  return MAIL_BRAND_LOGO_URL_RE.test(src) && typeof window !== 'undefined'
    && src.startsWith(`${window.location.origin}/mail-brands/`);
}

/** Схемы, с которыми ссылка в письме имеет смысл. */
const LINK_SCHEME_RE = /^(?:https?|mailto|tel):/i;

/** Подгрузка из CSS: url(…), image-set(…), @import — по ним грузится чужой ресурс. */
const REMOTE_CSS_RE = /url\s*\(|image-set\s*\(|@import/i;

/** Опасные конструкции в значениях CSS (вырезаются жёстко после декодирования escape-последовательностей). */
const DANGEROUS_CSS_VALUE_RE = /url\s*\(|image-set\s*\(|expression\s*\(|javascript\s*:|vbscript\s*:|data\s*:|@import|-moz-binding|behavior\s*:|[{}\\]/i;

/** Строгий allowlist безопасных CSS-свойств для инлайн-стилей писем (TEAM-032). */
const ALLOWED_CSS_PROPS: ReadonlySet<string> = new Set([
  'color',
  'background-color',
  'font-size',
  'font-weight',
  'font-style',
  'font-family',
  'text-align',
  'text-decoration',
  'line-height',
  'margin',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  'padding',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'border',
  'border-top',
  'border-right',
  'border-bottom',
  'border-left',
  'border-width',
  'border-style',
  'border-color',
  'border-top-width',
  'border-top-style',
  'border-top-color',
  'border-right-width',
  'border-right-style',
  'border-right-color',
  'border-bottom-width',
  'border-bottom-style',
  'border-bottom-color',
  'border-left-width',
  'border-left-style',
  'border-left-color',
  'border-collapse',
  'border-spacing',
  'border-radius',
  'width',
  'max-width',
  'min-width',
  'height',
  'vertical-align',
  'white-space',
  'list-style',
  'list-style-type',
  'display',
]);

/** Безопасные значения свойства display (без none и нестандартных значений). */
const ALLOWED_DISPLAY_VALUES: ReadonlySet<string> = new Set([
  'block',
  'inline',
  'inline-block',
  'table',
  'table-row',
  'table-cell',
  'flex',
  'inline-flex',
]);

/**
 * Декодирование CSS-комментариев и backslash-экранирования по CSS Syntax Level 3:
 * `\\[0-9a-fA-F]{1,6}\s?` и `\\.` — выполняется ДО разбора свойств и значений,
 * чтобы обфускации вида `\75 rl(...)` и `pos\69 tion: fixed` не обходили фильтр.
 */
function decodeCssEscapes(raw: string): string {
  const withoutComments = raw
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\*[\s\S]*$/g, '');
  return withoutComments
    .replace(/\\([0-9a-fA-F]{1,6})(?:\r\n|[ \t\r\n\f])?|\\(?:\r\n|[\r\n\f])|\\(.)/g, (_m, hex?: string, ch?: string) => {
      if (hex !== undefined) {
        const cp = parseInt(hex, 16);
        if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
          return '\uFFFD';
        }
        return safeFromCodePoint(cp);
      }
      return ch ?? '';
    })
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
}

/**
 * Очистка атрибута style по строгому allowlist свойств и безопасных значений.
 * Возвращает очищенный CSS и признак наличия удалённых внешних CSS-ресурсов.
 */
function sanitizeInlineStyle(rawStyle: string): { style: string; hadRemoteCss: boolean } {
  const decoded = decodeCssEscapes(rawStyle);
  const hadRemoteCss = REMOTE_CSS_RE.test(decoded);
  const kept: string[] = [];

  for (const part of decoded.split(';')) {
    const decl = part.trim();
    if (!decl || decl.startsWith('@')) continue;
    const colon = decl.indexOf(':');
    if (colon <= 0) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const val = decl.slice(colon + 1).trim();
    if (!ALLOWED_CSS_PROPS.has(prop)) continue;
    if (!val || DANGEROUS_CSS_VALUE_RE.test(val) || /[<>]/.test(val)) continue;
    if (prop === 'display') {
      const normalized = val.replace(/\s*!important\s*$/i, '').trim().toLowerCase();
      if (!ALLOWED_DISPLAY_VALUES.has(normalized)) continue;
    }
    kept.push(`${prop}:${val}`);
  }

  return { style: kept.join(';'), hadRemoteCss };
}

/**
 * Пост-обработка санитизированного HTML письма.
 *
 * Ссылки: внешние всегда открываем в новой вкладке. Без этого клик по ссылке
 * в теле письма уводил из приложения целиком — вместе с открытой веткой и
 * набранным ответом; вернуться можно было только «назад» с перезагрузкой.
 * rel обязателен: открытая вкладка иначе получает доступ к window.opener.
 * mailto:/tel: оставляем как есть — их подхватывает почтовик или телефон,
 * а пустая вкладка от них только мешает.
 *
 * Адрес ссылки, схемы которого нет в списке, снимаем совсем. data: разрешён
 * общим фильтром ради встроенных картинок, но в href это готовая страница с
 * чужим содержимым; относительный адрес в письме ведёт на наш же домен и
 * притворяется нашей страницей. Ни то, ни другое в письме не нужно.
 *
 * Картинки: data: допустим ТОЛЬКО как data:image/*;base64 (см. DATA_IMAGE_RE);
 * http/https — как есть, либо (при чтении письма) без адреса до «Показать
 * картинки»; cid: — пометкой data-cid для подстановки из вложений. Всё прочее
 * в src вырезаем вместе с картинкой.
 *
 * Стили: декодируем CSS-экранирование и пропускаем только строгий allowlist
 * безопасных свойств без position, url(), expression(), javascript: и @import.
 */
const OUTLOOK_HTML_TEXT_NOISE_RE = /\[\s*cid:[^\]]*\]|\[\s*replmarker\s*\]|\breplmarker\b/i;
const OUTLOOK_HTML_TEXT_STRIP_RE = /\[\s*cid:[^\]]*\]|\[\s*replmarker\s*\]|\breplmarker\b/gi;

function stripOutlookTextNoise(root: HTMLElement): void {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  let cur = walker.nextNode();
  while (cur) {
    nodes.push(cur as Text);
    cur = walker.nextNode();
  }
  for (const node of nodes) {
    const val = node.nodeValue ?? '';
    if (!OUTLOOK_HTML_TEXT_NOISE_RE.test(val)) continue;
    const next = val.replace(OUTLOOK_HTML_TEXT_STRIP_RE, '').replace(/[ \t]{2,}/g, ' ');
    node.nodeValue = next;
    const parent = node.parentElement;
    if (
      parent &&
      parent !== root &&
      (parent.tagName === 'P' || parent.tagName === 'DIV' || parent.tagName === 'SPAN') &&
      !parent.querySelector('img,table,hr,br') &&
      !parent.textContent?.trim()
    ) {
      parent.remove();
    }
  }
}

function hardenLinksAndImages(clean: string, opts: MailBodyOptions): MailBodyResult {
  const hasStyle = /style\s*=/i.test(clean);
  const hasBgAttr = !opts.remoteImages && /background\s*=/i.test(clean);
  const hasOutlookNoise = OUTLOOK_HTML_TEXT_NOISE_RE.test(clean);
  if (!hasStyle && !hasBgAttr && !hasOutlookNoise && !clean.includes('<a') && !clean.includes('<img') && !clean.includes('data:')) {
    return { html: clean, blockedRemote: 0 };
  }

  const doc = new DOMParser().parseFromString(clean, 'text/html');
  let blockedRemote = 0;

  if (hasOutlookNoise) {
    stripOutlookTextNoise(doc.body);
  }

  if (hasStyle) {
    for (const el of Array.from(doc.querySelectorAll('[style]'))) {
      const raw = el.getAttribute('style') ?? '';
      const { style, hadRemoteCss } = sanitizeInlineStyle(raw);
      if (hadRemoteCss && !opts.remoteImages) blockedRemote += 1;
      if (style) el.setAttribute('style', style);
      else el.removeAttribute('style');
    }
  }

  for (const a of Array.from(doc.querySelectorAll('a[href]'))) {
    const href = (a.getAttribute('href') ?? '').trim();
    if (!LINK_SCHEME_RE.test(href)) { a.removeAttribute('href'); continue; }
    if (!/^https?:/i.test(href)) continue;   // mailto/tel открывает система, вкладка не нужна
    a.setAttribute('target', '_blank');
    a.setAttribute('rel', 'noopener noreferrer');
  }

  // Фон из атрибута background — такой же пиксель слежения, как <img>.
  if (!opts.remoteImages) {
    for (const el of Array.from(doc.querySelectorAll('[background]'))) {
      el.removeAttribute('background');
      blockedRemote += 1;
    }
  }
  for (const img of Array.from(doc.querySelectorAll('img'))) {
    const src = (img.getAttribute('src') ?? '').trim();
    if (DATA_IMAGE_RE.test(src)) continue;
    if (/^https?:/i.test(src)) {
      // Свой фирменный логотип (оформление письма) — не пиксель слежения.
      if (opts.remoteImages || isOwnBrandLogo(src)) continue;
      // Адрес не теряем: по «Показать картинки» письмо перерисуется с ним.
      img.removeAttribute('src');
      img.removeAttribute('srcset');
      img.setAttribute('data-blocked-src', '');
      blockedRemote += 1;
      continue;
    }
    const cid = /^cid:(.+)$/i.exec(src)?.[1]?.trim();
    if (cid && opts.cidImages) {
      img.removeAttribute('src');
      img.setAttribute('data-cid', cid.replace(/^<|>$/g, ''));
      continue;
    }
    img.remove();
  }

  return { html: doc.body.innerHTML, blockedRemote };
}

/**
 * Конвертация HTML → plain-text для text-версии письма:
 * <br>→\n, закрытие блочных тегов→\n, удаление прочих тегов, декод сущностей,
 * схлопывание лишних пустых строк, trim.
 */
export function htmlToPlain(html: string | null | undefined): string {
  if (!html) return '';
  const withBreaks = String(html)
    .replace(/\r\n/g, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(BLOCK_TAGS_RE, '\n')
    .replace(/<[^>]+>/g, ''); // удаляем оставшиеся теги

  const decoded = decodeEntities(withBreaks);

  return decoded
    .replace(/ /g, ' ')        // неразрывный пробел → обычный
    .replace(/[ \t]+\n/g, '\n')     // хвостовые пробелы у строк
    .replace(/\n{3,}/g, '\n\n')     // не более одной пустой строки подряд
    .trim();
}

/** Декодирование базовых HTML-сущностей (именованных и числовых). */
function decodeEntities(text: string): string {
  let result = text;
  for (const [entity, char] of Object.entries(ENTITY_MAP)) {
    result = result.split(entity).join(char);
  }
  // числовые: &#123; и &#x1F600;
  result = result.replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) =>
    safeFromCodePoint(parseInt(hex, 16)),
  );
  result = result.replace(/&#(\d+);/g, (_m, dec: string) =>
    safeFromCodePoint(parseInt(dec, 10)),
  );
  return result;
}

function safeFromCodePoint(code: number): string {
  if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return '';
  try {
    return String.fromCodePoint(code);
  } catch {
    return '';
  }
}

/** Экранирование plain-текста для безопасной вставки в HTML-разметку. */
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Похоже ли значение на HTML (есть теги) — для выбора режима цитирования. */
function looksLikeHtml(value: string): boolean {
  return /<[a-z][\s\S]*>/i.test(value);
}

/**
 * Цитата исходного письма для reply/forward.
 * Принимает либо HTML, либо plain-text:
 * - HTML — санитизируется и оборачивается в <blockquote>;
 * - plain — экранируется, переносы → <br>, и оборачивается в <blockquote>.
 * Возвращает безопасный HTML-фрагмент.
 */
export function quoteHtml(content: string | null | undefined): string {
  if (!content) return '';
  const raw = String(content);
  if (!raw.trim()) return '';

  if (looksLikeHtml(raw)) {
    const safe = sanitizeHtml(raw);
    if (!safe) return '';
    return wrapBlockquote(safe);
  }

  const escaped = escapeHtml(raw).replace(/\r\n/g, '\n').replace(/\n/g, '<br>');
  return wrapBlockquote(escaped);
}

function wrapBlockquote(inner: string): string {
  return `<blockquote style="margin:0 0 0 0.8rem;padding-left:0.8rem;border-left:2px solid #d1d5db;color:#6b7280;">${inner}</blockquote>`;
}

/** Пустой ли rich-text по факту (нет видимого текста и нет картинок/контента). */
export function isHtmlEmpty(html: string | null | undefined): boolean {
  return htmlToPlain(html).length === 0;
}
