// Очистка оформленного комментария перед показом.
//
// Сервер уже чистит HTML при сохранении, но лента показывает и то, что могло
// попасть в базу иначе (импорт, прямой запрос к API в прошлом). Второй слой
// защиты стоит дёшево, а разбор последствий XSS в ленте — дорого.

import DOMPurify from 'dompurify';
import { canonicalTeamerpGitReferences } from '../lib/teamerp-links';

// Набор совпадает с серверным (apps/api/src/comments/rich-text.ts): комментарий —
// это переписка, а не вёрстка. Расхождение наборов означало бы, что часть
// оформления молча пропадает при показе.
const ALLOWED_TAGS = [
  'p', 'br', 'b', 'strong', 'i', 'em', 'u', 's', 'code', 'pre',
  'ul', 'ol', 'li', 'blockquote', 'a', 'span', 'img',
  // Блочный ввод: заголовки, разделитель, чек-листы.
  'h2', 'h3', 'hr', 'label', 'input', 'div',
];

const ALLOWED_ATTR = [
  'href', 'target', 'rel', 'data-mention', 'data-id',
  'data-type', 'data-checked', 'type', 'checked', 'disabled',
  'src', 'alt',
];

const SAFE_IMG_SRC_RE = /^(?:\/api\/(?:files|records|attachments)\/|blob:)/;
// Стандартная схема DOMPurify + blob: (чтобы скриншоты blob: проходили на <img>;
// для остальных тегов вроде <a> схему blob: дополнительно отсекаем ниже).
const ALLOWED_URI_RE = /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|blob):|[^a-z]|[a-z+.-]+(?:[^a-z+.:-]|$))/i;

function isSafeImgSrc(raw: string): boolean {
  const src = raw.trim();
  if (!src || !SAFE_IMG_SRC_RE.test(src)) return false;
  if (src.startsWith('/api/') && (src.includes('..') || src.includes('\\'))) return false;
  return true;
}

export function sanitizeCommentHtml(raw: string): string {
  const fragment = DOMPurify.sanitize(canonicalTeamerpGitReferences(raw), {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    ALLOWED_URI_REGEXP: ALLOWED_URI_RE,
    ALLOW_DATA_ATTR: false,
    // Поле ввода в ленте допустимо только как галочка чек-листа: сервер уже
    // приводит его к безопасному виду, здесь страхуемся вторым слоем.
    FORBID_TAGS: [],
    FORBID_ATTR: ['style', 'srcset'],
    RETURN_DOM_FRAGMENT: true,
  });
  if (!fragment) return '';
  // Защита второго слоя для <input>: только отключённый чекбокс.
  for (const input of fragment.querySelectorAll('input')) {
    input.setAttribute('type', 'checkbox');
    input.setAttribute('disabled', 'disabled');
  }
  for (const el of [...fragment.querySelectorAll('img, [src]')]) {
    if (el.tagName !== 'IMG') {
      el.removeAttribute('src');
      continue;
    }
    const src = el.getAttribute('src') ?? '';
    if (!isSafeImgSrc(src)) {
      el.remove();
    }
  }
  for (const link of [...fragment.querySelectorAll('a[href]')]) {
    const href = (link.getAttribute('href') ?? '').trim().toLowerCase();
    if (href.startsWith('blob:')) link.removeAttribute('href');
  }
  const wrapper = document.createElement('div');
  wrapper.appendChild(fragment);
  return wrapper.innerHTML;
}
