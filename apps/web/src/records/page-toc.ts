import { t } from '@/i18n';
// Оглавление страницы записи.
//
// Санитайзер на сервере уже пропускает <nav data-toc> и атрибут id у заголовков
// (record-page/model.ts) — разметка была подготовлена, а генерации не было.
// Здесь она и появляется.
//
// Зачем: техзадание или условия договора на несколько экранов читаются сверху
// вниз ровно один раз. Дальше в них ищут конкретный раздел, и без оглавления
// это делается прокруткой.

/** Заголовок документа: уровень, текст и якорь. */
export interface TocEntry {
  level: number;
  text: string;
  id: string;
}

/**
 * Якорь из текста заголовка.
 *
 * Кириллицу не транслитерируем: браузеры давно понимают такие идентификаторы,
 * а транслитерация делает якорь нечитаемым («tehzadanie») и меняется от правил
 * к правилам. Небезопасные для селектора символы убираем.
 */
export function anchorOf(text: string, taken: ReadonlySet<string>): string {
  const base = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);

  // Идентификатор обязан начинаться не с цифры: «#2-этап» — невалидный селектор.
  const stem = base && !/^\d/.test(base) ? base : t('раздел-{v0}', { v0: base || t('без-названия') });

  // Одинаковые заголовки в документе — обычное дело («Условия» в двух разделах).
  // Без развода якорей обе ссылки вели бы на первый.
  if (!taken.has(stem)) return stem;
  for (let n = 2; ; n++) {
    const candidate = `${stem}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

const HEADING_RE = /<h([1-4])([^>]*)>([\s\S]*?)<\/h\1>/gi;

/** Текст заголовка без разметки. */
function plainText(html: string): string {
  return html.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Проставить якоря заголовкам и собрать оглавление.
 *
 * Возвращает изменённую разметку и перечень пунктов. Существующий id заголовка
 * сохраняется: на него могли уже сослаться снаружи.
 */
export function withAnchors(html: string): { html: string; entries: TocEntry[] } {
  const taken = new Set<string>();
  const entries: TocEntry[] = [];

  const out = html.replace(HEADING_RE, (whole, lvl: string, attrs: string, inner: string) => {
    const text = plainText(inner);
    if (!text) return whole;   // пустой заголовок в оглавлении не нужен

    const existing = /\bid="([^"]+)"/.exec(attrs)?.[1];
    const id = existing && !taken.has(existing) ? existing : anchorOf(text, taken);
    taken.add(id);
    entries.push({ level: Number(lvl), text, id });

    const cleaned = attrs.replace(/\s*\bid="[^"]*"/g, '');
    return `<h${lvl}${cleaned} id="${id}">${inner}</h${lvl}>`;
  });

  return { html: out, entries };
}

/**
 * Разметка оглавления. Пустой список даёт пустую строку: блок «Содержание» без
 * содержания — мусор на странице.
 *
 * Отступ задаётся классом по уровню, а не вложенными списками: заголовки в
 * документе часто идут не по порядку (h1 → h3), и восстановленная иерархия
 * врала бы о структуре.
 */
export function tocHtml(entries: readonly TocEntry[]): string {
  if (entries.length === 0) return '';
  const items = entries
    .map((e) => `<li class="toc-l${e.level}"><a href="#${e.id}">${escapeHtml(e.text)}</a></li>`)
    .join('');
  return `<nav data-toc="1"><ul>${items}</ul></nav>`;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Убрать ранее вставленное оглавление — перед тем как собрать новое. */
export function stripToc(html: string): string {
  return html.replace(/<nav\b[^>]*\bdata-toc\b[^>]*>[\s\S]*?<\/nav>/gi, '');
}
