import DOMPurify from 'dompurify';
import type { api, FieldRow } from '../api';
import { canonicalTeamerpGitReferences } from '../lib/teamerp-links';
import { shownInCard } from './field-visibility';
import {
  formatDateTime, isComment, isDeleted, isHidden, mentionSegments, withMentionNames,
  type FullRecord, type RecordAction,
} from './record-detail';
import { t } from '@/i18n';

type PrintField = [label: string, value: string | null | undefined];

/** В печати пропускаем скрытые поля и с заполненным значением. */
export function taskPrintFields(fields: readonly FieldRow[], format: (field: FieldRow) => string): PrintField[] {
  return fields
    .filter((f) => shownInCard(f, null)
      && !['checklist', 'priority', 'tokensIn', 'tokensOut', 'tokensCached'].includes(f.key))
    .map((f) => [f.name, format(f)]);
}

/** Загружаем сохранённое описание и остальные страницы той же ленты без изменения карточки. */
export async function taskPrintContent(
  task: Pick<FullRecord, 'id' | 'actions' | 'actionsMeta'>,
  source: Pick<typeof api, 'recordPage' | 'recordActions'>,
  current: () => boolean,
) {
  const page = await source.recordPage(task.id);
  if (!current()) return null;
  if (page.recordId !== task.id) throw new Error(t('Не удалось получить описание записи'));

  // Закреплённое сообщение может прийти и с карточкой, и на одной из старых страниц.
  const comments = new Map<number, RecordAction>();
  const add = (actions: readonly RecordAction[]) => {
    for (const action of actions) {
      if (!isComment(action)) continue;
      if (isDeleted(action) || isHidden(action)) comments.delete(action.id);
      else comments.set(action.id, action);
    }
  };
  add(task.actions);
  let cursor = task.actionsMeta?.oldestId;
  let more = task.actionsMeta?.hasMore;
  while (more) {
    if (cursor == null) throw new Error(t('Не удалось загрузить ленту комментариев'));
    const older = await source.recordActions(task.id, cursor, 200);
    if (!current()) return null;
    if (older.hasMore && (older.oldestId == null || older.oldestId >= cursor)) {
      throw new Error(t('Не удалось загрузить ленту комментариев'));
    }
    add(older.actions);
    cursor = older.oldestId;
    more = older.hasMore;
  }
  return { description: page.content, comments: [...comments.values()].sort((a, b) => a.id - b.id) };
}

export interface TaskPrint {
  id: number;
  title: string;
  /** Название типа записи в шапке («Договор», «Сделка», …). Без него — «Задача». */
  typeName?: string;
  /** Показывать секцию «Чек-лист» (есть только у задач; по умолчанию true). */
  includeChecklist?: boolean;
  /** Показывать секцию «Описание», даже если она пуста (по умолчанию true). */
  showEmptyDescription?: boolean;
  fields: PrintField[];
  description: string;
  checklist: readonly { done: boolean; text: string }[];
  comments: readonly RecordAction[];
  authorOf: (action: RecordAction) => string;
  people: ReadonlyMap<string, string>;
}

const STYLE = `
  @page { margin: 16mm }
  body { margin: 0; color: #141414; font: 11pt/1.45 Arial, sans-serif; overflow-wrap: anywhere }
  h1, h2, h3, .byline { break-after: avoid; line-height: 1.25 }
  h1 { font-size: 19pt; margin: 3pt 0 12pt }
  h2 { font-size: 14pt; margin: 16pt 0 6pt; border-bottom: 1px solid #999 }
  p, ul, ol, blockquote, pre { margin: 4pt 0 }
  pre, .plain { white-space: pre-wrap }
  article { margin-top: 10pt }
  .byline { color: #464646; font-size: 10pt; font-weight: bold }
  table { width: 100%; table-layout: fixed; border-collapse: collapse }
  td, th { border: 1px solid #aaa; padding: 3pt }
`;

// В печатный документ попадает только текстовая разметка. Ссылки остаются
// подписями, адреса вложений и служебные атрибуты туда не переносятся.
function richText(html: string): DocumentFragment {
  const fragment = DOMPurify.sanitize(html, {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: [
      'p', 'br', 'b', 'strong', 'i', 'em', 'u', 's', 'code', 'pre', 'sub', 'sup',
      'ul', 'ol', 'li', 'blockquote', 'div', 'hr', 'h1', 'h2', 'h3', 'h4',
      'table', 'thead', 'tbody', 'tr', 'th', 'td',
    ],
    ALLOWED_ATTR: ['data-checked'],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    ADD_FORBID_CONTENTS: ['button', 'textarea', 'select'],
  });
  if (!fragment) throw new Error(t('Не удалось подготовить текст задачи к печати'));
  for (const el of fragment.querySelectorAll('[data-checked]')) {
    if (el.tagName === 'LI') el.prepend(el.getAttribute('data-checked') === 'true' ? '☑ ' : '☐ ');
    el.removeAttribute('data-checked');
  }
  return fragment;
}

function renderTask(doc: Document, task: TaskPrint): void {
  const put = (parent: HTMLElement, tag: string, text = '', cls = '') => {
    const node = doc.createElement(tag);
    if (cls) node.className = cls;
    node.textContent = text;
    parent.append(node);
    return node;
  };
  doc.documentElement.lang = 'ru';
  doc.title = task.typeName
    ? t('{v0} №{v1}', { v0: task.typeName, v1: task.id })
    : t('Задача №{v0}', { v0: task.id });
  put(doc.head, 'style', STYLE);
  const body = doc.body;
  put(body, 'div', doc.title, 'byline');
  put(body, 'h1', task.title, 'plain');
  for (const [label, value] of task.fields) {
    if (!value) continue;
    const line = put(body, 'p', '', 'plain');
    put(line, 'strong', label + ' — ');
    line.append(value);
  }
  const description = richText(task.description);
  const hasDescription = Boolean(description.textContent?.trim());
  if (hasDescription || task.showEmptyDescription !== false) {
    put(body, 'h2', t('Описание'));
    put(body, 'div', '', 'plain').append(hasDescription ? description : '—');
  }
  if (task.includeChecklist !== false) {
    put(body, 'h2', t('Чек-лист'));
    if (!task.checklist.length) body.append('—');
    for (const item of task.checklist) put(body, 'p', (item.done ? '☑ ' : '☐ ') + item.text, 'plain');
  }
  put(body, 'h2', t('Комментарии'));
  if (!task.comments.length) body.append('—');
  for (const action of task.comments) {
    const article = put(body, 'article');
    put(article, 'div', `${task.authorOf(action)} · ${formatDateTime(action.createdAt)}`, 'byline');
    const raw = action.payload?.html;
    const html = typeof raw === 'string' && raw.trim()
      ? richText(withMentionNames(canonicalTeamerpGitReferences(raw), task.people)) : null;
    if (html?.textContent?.trim()) put(article, 'div', '', 'plain').append(html);
    else {
      const parts = mentionSegments(canonicalTeamerpGitReferences(action.text ?? ''), task.people);
      put(article, 'p', parts.map((p) => p.text).join('') || '—', 'plain');
    }
  }
}

/** Собственный документ печатается целиком, независимо от прокрутки и модальных окон. */
export function printTask(task: TaskPrint): void {
  const frame = document.createElement('iframe');
  frame.title = task.typeName
    ? t('Печатная форма: {v0}', { v0: task.typeName })
    : t('Печатная форма задачи');
  frame.tabIndex = -1;
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:210mm;border:0;pointer-events:none';
  document.body.append(frame);
  // Некоторые браузеры возвращают управление ещё до закрытия диалога печати.
  const fallback = window.setTimeout(() => frame.remove(), 60_000);
  const cleanup = () => { window.clearTimeout(fallback); frame.remove(); };
  try {
    const target = frame.contentWindow;
    if (!target) throw new Error(t('Печать в этом браузере недоступна'));
    renderTask(target.document, task);
    target.addEventListener('afterprint', cleanup, { once: true });
    target.print();
  } catch (error) {
    cleanup();
    throw error;
  }
}
