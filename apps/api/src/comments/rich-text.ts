// Оформленный текст комментария: очистка HTML и разбор упоминаний.
//
// Комментарий теперь может приходить с форматированием и упоминаниями людей и
// записей. Всё, что пришло из браузера, проходит очистку ЗДЕСЬ, на сервере:
// очистка в браузере — удобство, а не защита, её обходит любой прямой запрос
// к API.
//
// Простой текст комментария (колонка text) сохраняется по-прежнему: по нему
// работают поиск, уведомления и сводки, а прежние записи ленты вообще не знают
// про HTML.

import sanitizeHtml from 'sanitize-html';
import { decodeHtmlEntities } from '../html-entities.js';

/** Упоминание в комментарии: человек или запись системы. */
export interface Mention {
  kind: 'user' | 'record';
  id: number;
  label: string;
}

// Набор намеренно узкий: комментарий — это переписка, а не вёрстка. Ни картинок,
// ни таблиц, ни стилей: они превращают ленту в свалку и расширяют поверхность атаки.
const ALLOWED_TAGS: readonly string[] = [
  'p', 'br', 'b', 'strong', 'i', 'em', 'u', 's', 'code', 'pre',
  'ul', 'ol', 'li', 'blockquote', 'a', 'span',
  // Блочный ввод: заголовки, разделитель и чек-листы.
  'h2', 'h3', 'hr', 'label', 'input', 'div',
  // Оформление текста: подчёркивание и выделение маркером.
  'mark', 'sup', 'sub',
  // Картинка из буфера: скриншот в комментарии объясняет проблему лучше
  // абзаца текста. Источник ограничен нашими же файлами — см. transformTags.
  'img',
];

const MAX_HTML = 100_000;

export const commentSanitizeOptions: sanitizeHtml.IOptions = {
  allowedTags: [...ALLOWED_TAGS],
  allowedAttributes: {
    a: ['href', 'target', 'rel', 'data-mention', 'data-id'],
    // Чек-лист редактора: разметка держится на этих атрибутах, без них список
    // превратился бы в обычные пункты без галочек.
    ul: ['data-type'],
    li: ['data-type', 'data-checked', 'style'],
    input: ['type', 'checked', 'disabled'],
    // Стили допускаем только там, где ими задаётся оформление текста, и только
    // из списка ниже: произвольный style — это позиционирование поверх чужого
    // интерфейса и подмена содержимого страницы. Блочным элементам (div, aside)
    // стиль не даём вовсе.
    span: ['data-mention', 'data-id', 'style'],
    blockquote: ['style'],
    mark: ['style', 'data-color'],
    p: ['style'],
    img: ['src', 'alt', 'title'],
    h1: ['style'], h2: ['style'], h3: ['style'], h4: ['style'],
  },

  /**
   * Разрешённые свойства стиля и допустимые значения.
   *
   * Цвет ограничен привычными записями (#hex, rgb, названия), выравнивание —
   * четырьмя вариантами. Всё прочее — размеры, позиционирование, фон целиком —
   * отбрасывается: ими подделывают вид страницы.
   */
  allowedStyles: {
    '*': {
      color: [/^#[0-9a-f]{3,8}$/i, /^rgba?\([\d\s.,%/]+\)$/i, /^[a-z]{3,20}$/i],
      'background-color': [/^#[0-9a-f]{3,8}$/i, /^rgba?\([\d\s.,%/]+\)$/i, /^[a-z]{3,20}$/i],
      'text-align': [/^(left|right|center|justify)$/],
      // Размер — только разумный диапазон: font-size:0 делает текст невидимым
      // на экране, но он остаётся в поиске и в выгрузке — приписка, которой
      // не видно в карточке.
      'font-size': [/^(1[0-9]|2[0-9]|3[0-2])px$/, /^(0\.(75|875)|1(\.(125|25|5|75))?|2)rem$/],
      // Семейство — только из наших наборов: произвольное имя тянет внешний
      // шрифт и выдаёт факт открытия документа третьей стороне.
      'font-family': [/^(Inter|Georgia|"?Times New Roman"?|Arial|"?Courier New"?|ui-monospace|ui-sans-serif|serif|sans-serif|monospace)(\s*,\s*[a-z-]+)*$/i],
    },
  },
  // Схемы ограничены: javascript: и data: в ссылке — прямой путь к запуску кода.
  allowedSchemes: ['http', 'https', 'mailto', 'tel'],
  // src проверяем наравне с href: без этого в картинку проходит и javascript:,
  // и data:, и file: — схема там не проверялась вообще.
  allowedSchemesAppliedToAttributes: ['href', 'src'],
  // «//чужой.сайт/пиксель.png» — это внешний адрес без схемы: так мимо проверки
  // схем в письмо и в карточку заводят следящий пиксель.
  allowProtocolRelative: false,
  transformTags: {
    /**
     * Внешняя ссылка не должна получать доступ к открывшей её вкладке.
     * Якорь внутри документа (#заголовок) — не внешняя ссылка: новая вкладка
     * вместо прокрутки к разделу делает оглавление бесполезным.
     */
    /**
     * Картинка — только своя.
     *
     * Внешний адрес в теге картинки — это следящий пиксель: он сообщает чужому
     * серверу, кто и когда открыл карточку, и подменяется в любой момент.
     * Пропускаем только относительные пути к нашим же файлам записи.
     */
    img: (_tagName, attribs) => {
      const src = String(attribs.src ?? '');
      const own =
        (/^\/api\/(records\/\d+\/files|attachments)\//.test(src)
          || /^\/api\/files\/[a-f0-9]{16,64}(\.(png|jpe?g|gif|webp))?$/i.test(src))
        && !/\.svg(?:[?#]|$)/i.test(src);
      if (!own) return { tagName: 'span', attribs: {}, text: '' };
      const out: Record<string, string> = { src };
      if (attribs.alt) out.alt = String(attribs.alt).slice(0, 200);
      return { tagName: 'img', attribs: out };
    },
    a: (_tagName, attribs) => {
      const href = String(attribs.href ?? '');
      const isAnchor = href.startsWith('#');
      const out: Record<string, string> = isAnchor
        ? { href }
        : { ...attribs, target: '_blank', rel: 'noopener noreferrer' };
      return { tagName: 'a', attribs: out };
    },
    /**
     * Поле ввода в комментарии допустимо ровно одно — галочка чек-листа, и та
     * недоступная для нажатия. Иначе через разрешённый тег проходит поле пароля,
     * а лента видна всем участникам записи: готовая ловушка для сбора данных.
     * Состояние переключается правкой комментария, а не кликом в ленте.
     */
    input: (_tagName, attribs) => ({
      tagName: 'input',
      attribs: {
        type: 'checkbox',
        disabled: 'disabled',
        ...(attribs.checked != null ? { checked: 'checked' } : {}),
      },
    }),
  },
  disallowedTagsMode: 'discard',
};

/** Очистить HTML комментария. Пустая строка — комментарий без оформления. */
export function sanitizeCommentHtml(raw: string | null | undefined): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  return sanitizeHtml(trimmed.slice(0, MAX_HTML), commentSanitizeOptions).trim();
}

/**
 * Достать упоминания из очищенного HTML.
 *
 * Разбираем ИМЕННО очищенный HTML, а не то, что прислал клиент: список
 * упоминаний рождает уведомления и связи между записями, и доверять здесь
 * присланному отдельным полем нельзя — оно может не соответствовать тексту.
 */
export function extractMentions(html: string): Mention[] {
  const found = new Map<string, Mention>();
  // Порядок атрибутов задаёт редактор, и он может измениться от версии к версии,
  // поэтому тег и его атрибуты разбираем по отдельности.
  const tagRe = /<(span|a)\b([^>]*)>(.*?)<\/\1>/gi;

  for (const tag of html.matchAll(tagRe)) {
    const attrs = tag[2] ?? '';
    const kindRaw = /\bdata-mention="(user|record)"/i.exec(attrs)?.[1];
    if (!kindRaw) continue;

    const id = Number(/\bdata-id="(\d+)"/i.exec(attrs)?.[1]);
    if (!Number.isInteger(id) || id <= 0) continue;

    const kind = kindRaw.toLowerCase() === 'record' ? 'record' : 'user';
    const label = (tag[3] ?? '').replace(/<[^>]*>/g, '').trim().slice(0, 200);
    found.set(`${kind}:${id}`, { kind, id, label });
  }

  return [...found.values()];
}

/**
 * Простой текст из HTML — для колонки text, поиска и уведомлений.
 * Блочные границы превращаем в переводы строк, а соседние ячейки таблиц —
 * в пробел, иначе заголовки и ячейки слипаются в одно слово (#616).
 */
export function htmlToPlainText(html: string): string {
  const withBreaks = html
    // Служебные переносы и отступы между структурными тегами таблицы (pretty-printed HTML).
    .replace(/(<\/?(?:table|thead|tbody|tfoot|tr)\b[^<>]*>)[ \t\r\n]+(?=<\/?(?:table|thead|tbody|tfoot|tr|t[dh])\b)/gi, '$1')
    // Внутри ячейки таблицы редактор (TipTap) оборачивает текст в <p>/<div>:
    // убираем закрывающий тег прямо перед </td>/</th>, чтобы ячейки одной строки
    // шли через пробел, а не склеивались и не рвали строку на отдельные абзацы.
    .replace(/<\/(?:p|div)\s*>\s*(?=<\/t[dh]\s*>)/gi, '')
    .replace(/<\/t[dh]\s*>\s*(?=<\/tr\s*>)/gi, '')
    .replace(/<\/t[dh]\s*>[ \t\r\n]*(?=<t[dh]\b)/gi, ' ')
    .replace(/<\/t[dh]\s*>/gi, ' ')
    .replace(/<\/(p|div|li|blockquote|pre|h[1-6]|tr|summary|details|aside|figcaption|caption|dt|dd)\s*>/gi, '\n')
    .replace(/<(?:br|hr)\s*\/?>/gi, '\n');

  const text = sanitizeHtml(withBreaks, { allowedTags: [], allowedAttributes: {} });

  return text
    // Сущности разбирает общий декодер: «&laquo;», «&mdash;» и числовые вроде
    // «&#160;» прежде доезжали до ленты как есть.
    .replace(/&[#a-z0-9]+;/gi, (m) => decodeHtmlEntities(m))
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
