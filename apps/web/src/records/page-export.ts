// Выгрузка страницы записи в Markdown и в самостоятельный HTML-файл.
//
// Своё преобразование, а не библиотека: разметку страницы создаёт наш же
// редактор и чистит наш же сервер, набор тегов маленький и известен целиком.
// Внешний конвертер пришлось бы всё равно донастраивать под чек-листы и
// упоминания, а поведение на незнакомых тегах у него непредсказуемо.

import { withAnchors, tocHtml, stripToc } from './page-toc';
import { t } from '@/i18n';

/** Экранировать символы, которые Markdown принял бы за разметку. */
function escapeMd(text: string): string {
  return text.replace(/([\\`*_[\]])/g, '\\$1');
}

function textOf(node: Node): string {
  return (node.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/** Строчная разметка: жирный, курсив, код, ссылки, упоминания. */
function inline(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return escapeMd((node.textContent ?? '').replace(/\s+/g, ' '));
  if (node.nodeType !== Node.ELEMENT_NODE) return '';

  const el = node as HTMLElement;
  const inner = Array.from(el.childNodes).map(inline).join('');

  switch (el.tagName) {
    case 'STRONG': case 'B': return inner.trim() ? `**${inner}**` : '';
    case 'EM': case 'I': return inner.trim() ? `*${inner}*` : '';
    case 'S': case 'STRIKE': return inner.trim() ? `~~${inner}~~` : '';
    case 'CODE': return `\`${textOf(el)}\``;
    case 'BR': return '  \n';
    case 'A': {
      const href = el.getAttribute('href');
      return href ? `[${inner}](${href})` : inner;
    }
    // Упоминание остаётся текстом: в выгруженном файле ссылка на запись нашей
    // системы бесполезна, а имя человека или номер записи — нет.
    case 'SPAN': return inner;
    default: return inner;
  }
}

function listToMd(el: HTMLElement, depth: number): string {
  const pad = '  '.repeat(depth);
  const ordered = el.tagName === 'OL';
  const isTaskList = el.getAttribute('data-type') === 'taskList';

  return Array.from(el.children).map((li, i) => {
    const item = li as HTMLElement;
    const nested = Array.from(item.querySelectorAll(':scope > ul, :scope > ol')) as HTMLElement[];
    for (const n of nested) n.remove();

    const body = inline(item).trim();
    const marker = isTaskList
      ? `- [${item.getAttribute('data-checked') === 'true' ? 'x' : ' '}]`
      : ordered ? `${i + 1}.` : '-';

    const sub = nested.map((n) => listToMd(n, depth + 1)).join('');
    return `${pad}${marker} ${body}\n${sub}`;
  }).join('');
}

function tableToMd(el: HTMLElement): string {
  const rows = Array.from(el.querySelectorAll('tr'));
  if (rows.length === 0) return '';

  const cells = (tr: Element): string[] =>
    Array.from(tr.children).map((c) => inline(c).trim().replace(/\|/g, '\\|') || ' ');

  const head = cells(rows[0]!);
  // Разделитель обязателен: без него это не таблица, а слипшиеся строки.
  const divider = head.map(() => '---');
  const body = rows.slice(1).map((tr) => `| ${cells(tr).join(' | ')} |`);

  return [`| ${head.join(' | ')} |`, `| ${divider.join(' | ')} |`, ...body].join('\n') + '\n\n';
}

function blockToMd(el: HTMLElement): string {
  switch (el.tagName) {
    case 'H1': return `# ${inline(el).trim()}\n\n`;
    case 'H2': return `## ${inline(el).trim()}\n\n`;
    case 'H3': return `### ${inline(el).trim()}\n\n`;
    case 'H4': return `#### ${inline(el).trim()}\n\n`;
    case 'P': {
      const body = inline(el).trim();
      return body ? `${body}\n\n` : '';
    }
    case 'UL': case 'OL': return `${listToMd(el, 0)}\n`;
    case 'BLOCKQUOTE':
      return inline(el).trim().split('\n').map((l) => `> ${l}`).join('\n') + '\n\n';
    case 'PRE': return `\`\`\`\n${(el.textContent ?? '').trim()}\n\`\`\`\n\n`;
    case 'HR': return '---\n\n';
    case 'TABLE': return tableToMd(el);
    case 'DIV': return Array.from(el.children).map((c) => blockToMd(c as HTMLElement)).join('');
    default: {
      const body = inline(el).trim();
      return body ? `${body}\n\n` : '';
    }
  }
}

/** Страница в Markdown. Пустая разметка даёт пустую строку, а не «undefined». */
export function pageToMarkdown(html: string, title?: string): string {
  const doc = new DOMParser().parseFromString(`<div id="root">${html}</div>`, 'text/html');
  const root = doc.getElementById('root');
  if (!root) return '';

  const body = Array.from(root.children).map((c) => blockToMd(c as HTMLElement)).join('');
  const head = title ? `# ${title}\n\n` : '';
  return (head + body).replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

/**
 * Самостоятельный HTML-файл: открывается в браузере и печатается как есть.
 *
 * В выгрузку добавляется оглавление: техзадание или условия договора на
 * несколько экранов читают сверху вниз один раз, а дальше ищут в них конкретный
 * раздел. В самом редакторе оглавления нет намеренно — ProseMirror выбрасывает
 * при разборе неизвестные теги (<nav>) и незарегистрированные атрибуты (id у
 * заголовка), так что встроенное оглавление требует своего узла с NodeView.
 * Выгрузка — обычный HTML, и здесь это ничего не стоит.
 */
export function pageToHtmlFile(html: string, title: string): string {
  const safeTitle = title.replace(/[<>&]/g, '');
  const { html: anchored, entries } = withAnchors(stripToc(html));
  const toc = tocHtml(entries);
  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<title>${safeTitle}</title>
<style>
  body { font: 16px/1.65 -apple-system, "Segoe UI", Roboto, sans-serif; max-width: 46rem; margin: 3rem auto; padding: 0 1.25rem; color: #1a1a1a; }
  h1 { font-size: 1.8rem; } h2 { font-size: 1.4rem; } h3 { font-size: 1.15rem; }
  table { border-collapse: collapse; width: 100%; margin: 1rem 0; }
  th, td { border: 1px solid #d4d4d8; padding: 0.4rem 0.6rem; text-align: left; vertical-align: top; }
  th { background: #f4f4f5; }
  blockquote { border-left: 3px solid #d4d4d8; margin: 1rem 0; padding-left: 1rem; color: #52525b; }
  pre { background: #f4f4f5; padding: 0.75rem 1rem; border-radius: 6px; overflow-x: auto; }
  ul[data-type="taskList"] { list-style: none; padding-left: 0.25rem; }
  ul[data-type="taskList"] li { display: flex; gap: 0.5rem; align-items: flex-start; }
  hr { border: 0; border-top: 1px solid #d4d4d8; margin: 1.5rem 0; }
  nav[data-toc] { margin: 1.5rem 0 2rem; padding: 0.75rem 1rem; background: #f8f8f9; border-radius: 6px; }
  nav[data-toc] ul { list-style: none; padding-left: 0; margin: 0; }
  nav[data-toc] a { color: #1a1a1a; text-decoration: none; }
  nav[data-toc] a:hover { text-decoration: underline; }
  nav[data-toc] .toc-l2 { padding-left: 1rem; }
  nav[data-toc] .toc-l3 { padding-left: 2rem; }
  nav[data-toc] .toc-l4 { padding-left: 3rem; }
  @media print { nav[data-toc] { background: none; padding-left: 0; } }
</style>
</head>
<body>
<h1>${safeTitle}</h1>
${toc}
${anchored}
</body>
</html>`;
}

/** Отдать файл на скачивание. Имя чистим: слэш в имени ломает сохранение. */
export function downloadFile(name: string, content: string, mime: string): void {
  const safe = name.replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 120) || t('документ');
  const url = URL.createObjectURL(new Blob([content], { type: `${mime};charset=utf-8` }));
  const a = document.createElement('a');
  a.href = url;
  a.download = safe;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
