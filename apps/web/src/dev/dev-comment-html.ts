// Очистка и гидратация HTML комментариев в карточке задачи «Разработки».
//
// Сервер хранит картинки комментария в payload.html как /api/files/<sha256>
// (либо /api/records/<id>/files/... и /api/attachments/...). Тег <img src>
// не отправляет заголовок Authorization, поэтому прямой запрос к /api/files/*
// даёт 401. Здесь мы:
//   1) чистим HTML через DOMPurify с разрешением безопасного <img>;
//   2) пропускаем только собственные относительные адреса (без внешних пикселей,
//      javascript:, data: и //);
//   3) подменяем src на уже загруженный blob: URL, а пока файл грузится —
//      рисуем заглушку без src, чтобы браузер вообще не слал 401-запросов.

import DOMPurify from 'dompurify';
import { canonicalTeamerpGitReferences } from '../lib/teamerp-links';
import { t } from '@/i18n';

const ALLOWED_TAGS = [
  'p', 'br', 'b', 'strong', 'i', 'em', 'u', 's', 'code', 'pre',
  'ul', 'ol', 'li', 'blockquote', 'a', 'span',
  'h2', 'h3', 'hr', 'label', 'input', 'div',
  'mark', 'sup', 'sub', 'img',
];

const ALLOWED_ATTR = [
  'href', 'target', 'rel', 'data-mention', 'data-id',
  'data-type', 'data-checked', 'type', 'checked', 'disabled',
  'src', 'alt', 'title',
];

/** Собственный защищённый адрес файла системы — единственный допустимый src для <img>. */
const OWN_FILE_URL_RE = /^\/api\/(?:files\/[a-f0-9]{64}|records\/\d+\/(?:files|attachments)\/[^\s"'<>]+|attachments\/\d+\/[^\s"'<>]+)$/;
const FILE_KEY_RE = /^\/api\/files\/([a-f0-9]{64})$/;

export function isOwnCommentImageUrl(src: string): boolean {
  const trimmed = src.trim();
  if (trimmed.includes('..') || trimmed.includes('\\')) return false;
  return OWN_FILE_URL_RE.test(trimmed);
}

/** Извлечь sha256-ключ из /api/files/<sha256> для api.fileBlob(key). */
export function fileKeyFromUrl(url: string): string | null {
  return FILE_KEY_RE.exec(url.trim())?.[1] ?? null;
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function sanitizeBase(raw: string): string {
  return DOMPurify.sanitize(canonicalTeamerpGitReferences(raw ?? ''), {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    ALLOW_DATA_ATTR: false,
    FORBID_TAGS: [],
    FORBID_ATTR: ['style', 'srcset'],
  });
}

function parseTemplate(html: string): HTMLTemplateElement | null {
  if (typeof document === 'undefined') return null;
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  return tpl;
}

/** Список уникальных внутренних URL картинок, встречающихся в HTML комментария. */
export function commentImageUrls(rawHtml: string | null | undefined): string[] {
  if (!rawHtml || !rawHtml.includes('<img')) return [];
  const clean = sanitizeBase(rawHtml);
  const tpl = parseTemplate(clean);
  if (!tpl) return [];
  const urls: string[] = [];
  const seen = new Set<string>();
  for (const img of tpl.content.querySelectorAll('img')) {
    const src = (img.getAttribute('src') ?? '').trim();
    if (isOwnCommentImageUrl(src) && !seen.has(src)) {
      seen.add(src);
      urls.push(src);
    }
  }
  return urls;
}

/**
 * Безопасный HTML комментария для v-html в DevTaskPanel:
 *  - внешние / небезопасные <img> удаляются;
 *  - загруженные картинки получают blob: objectURL из blobByUrl;
 *  - ещё грузящиеся — текстовую заглушку без сетевого src (0 запросов 401).
 */
export function renderDevCommentHtml(
  rawHtml: string | null | undefined,
  blobByUrl: Readonly<Record<string, string>> = {},
): string {
  if (!rawHtml || !rawHtml.trim()) return '';
  const clean = sanitizeBase(rawHtml);
  const tpl = parseTemplate(clean);
  if (!tpl) return clean;

  // Защита второго слоя для <input>: только отключённый чекбокс.
  for (const input of tpl.content.querySelectorAll('input')) {
    input.setAttribute('type', 'checkbox');
    input.setAttribute('disabled', 'disabled');
  }

  for (const img of [...tpl.content.querySelectorAll('img')]) {
    const src = (img.getAttribute('src') ?? '').trim();
    if (!isOwnCommentImageUrl(src)) {
      img.remove();
      continue;
    }
    const blobUrl = blobByUrl[src];
    if (blobUrl && blobUrl.startsWith('blob:')) {
      img.setAttribute('src', blobUrl);
      img.setAttribute('loading', 'lazy');
      img.setAttribute('class', 'mt-1.5 max-h-72 max-w-full rounded-md border border-border object-contain');
      if (!img.hasAttribute('alt')) img.setAttribute('alt', '');
    } else {
      const placeholder = document.createElement('span');
      placeholder.setAttribute('data-comment-img-loading', 'true');
      placeholder.setAttribute('class', 'mt-1 inline-flex items-center rounded border border-border/60 bg-muted/60 px-2 py-1 text-xs text-muted-foreground');
      placeholder.textContent = t('Загрузка изображения…');
      img.replaceWith(placeholder);
    }
  }

  return tpl.innerHTML;
}

/** Собрать HTML для отправки комментария со вставленными из буфера скриншотами. */
export function buildCommentHtmlWithImages(
  text: string,
  images: ReadonlyArray<{ url: string; name: string }>,
): string {
  const escaped = text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\n/g, '<br>');
  const imgTags = images
    .map((i) => `<p><img src="${escapeAttr(i.url)}" alt="${escapeAttr(i.name)}"></p>`)
    .join('');
  return `${escaped ? `<p>${escaped}</p>` : ''}${imgTags}`;
}
