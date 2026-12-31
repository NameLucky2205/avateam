import { normalizeAssistantRecordLinks } from '@avateam/shared';

// Разметка ответа ассистента: markdown-подмножество → безопасный HTML.
//
// Модель отвечает markdown'ом («1. **Создавать задачи** — …»), а панель
// показывала это строкой со звёздочками. Набор разметки в ответах маленький и
// предсказуемый — жирный, курсив, код, списки, заголовки, ссылки, — поэтому
// разбираем его сами: парсер markdown тянул бы в сборку десятки килобайт ради
// шести правил.
//
// БЕЗОПАСНОСТЬ. Текст пришёл от модели, а модель пересказывает то, что прочитала
// в данных: в заголовке задачи, в письме, в комментарии клиента. Это чужой ввод.
// Поэтому порядок строгий: сначала экранируем ВСЁ, потом строим разметку сами из
// экранированного текста. Ни один тег из ответа внутрь не попадает.

/** Номер записи в тексте: «#60225» отдельным словом, а не «telegram#12». */
const RECORD_MENTION = /(^|[\s(«"'>])#(\d{1,9})\b/g;
/** Ссылка целиком: только http(s), никаких javascript: и data:. */
const URL_RE = /\bhttps?:\/\/[^\s<>"')\uE000\uE001]+/g;

/** Собрать безопасный HTML ответа. */
export function renderAnswer(text: string, knownRecordIds: Iterable<number> = []): string {
  const source = normalizeAssistantRecordLinks(text, knownRecordIds).trim();
  if (!source) return '';

  const blocks: string[] = [];
  let list: { kind: 'ul' | 'ol'; items: string[] } | null = null;
  let paragraph: string[] = [];

  const flushParagraph = (): void => {
    if (paragraph.length === 0) return;
    blocks.push(`<p>${paragraph.join('<br>')}</p>`);
    paragraph = [];
  };
  const flushList = (): void => {
    if (!list) return;
    blocks.push(`<${list.kind}>${list.items.map((i) => `<li>${i}</li>`).join('')}</${list.kind}>`);
    list = null;
  };

  for (const rawLine of source.split('\n')) {
    const line = rawLine.trim();

    if (!line) {
      flushParagraph();
      flushList();
      continue;
    }

    const heading = /^#{1,6}\s+(.+)$/.exec(line);
    if (heading) {
      flushParagraph();
      flushList();
      // Заголовок ответа не спорит с заголовками страницы: начинаем с h3.
      blocks.push(`<h3>${inline(heading[1] ?? '')}</h3>`);
      continue;
    }

    const ordered = /^(\d{1,3})[.)]\s+(.+)$/.exec(line);
    if (ordered) {
      flushParagraph();
      if (list?.kind !== 'ol') { flushList(); list = { kind: 'ol', items: [] }; }
      list.items.push(inline(ordered[2] ?? ''));
      continue;
    }

    const bullet = /^[-*•]\s+(.+)$/.exec(line);
    if (bullet) {
      flushParagraph();
      if (list?.kind !== 'ul') { flushList(); list = { kind: 'ul', items: [] }; }
      list.items.push(inline(bullet[1] ?? ''));
      continue;
    }

    flushList();
    paragraph.push(inline(line));
  }

  flushParagraph();
  flushList();
  return blocks.join('');
}

/** Строчная разметка: код, жирный, курсив, ссылки, номера записей. */
function inline(text: string): string {
  let out = escapeHtml(text);

  // Код — первым: выносим в непрозрачные плейсхолдеры до остальных правил,
  // чтобы внутри `code` не срабатывали жирный/курсив, ссылки и номера записей.
  const codeSpans: string[] = [];
  let marker = '\uE000';
  while (out.includes(marker)) marker += '\uE001';
  out = out.replace(/`([^`]+)`/g, (_m, code: string) => {
    const idx = codeSpans.length;
    codeSpans.push(`<code>${code}</code>`);
    return `${marker}CODE_${idx}${marker}`;
  });

  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');

  out = out.replace(URL_RE, (url) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`);
  out = out.replace(
    RECORD_MENTION,
    (_m, before: string, id: string) =>
      `${before}<a href="#" class="ai-record-link" data-record-id="${id}">#${id}</a>`,
  );

  if (codeSpans.length > 0) {
    const restoreRe = new RegExp(`${marker}CODE_(\\d+)${marker}`, 'g');
    out = out.replace(restoreRe, (_m, idx: string) => codeSpans[Number(idx)] ?? '');
  }
  return out;
}

/** Экранировать всё, что пришло от модели: это чужой ввод, а не разметка. */
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
