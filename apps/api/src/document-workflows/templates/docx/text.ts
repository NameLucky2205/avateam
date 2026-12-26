// Текст .docx для сверки: абзацы тела, ячейки таблиц, колонтитулы и сноски —
// отдельно, правки рецензирования и комментарии — отдельными списками.
//
// Один и тот же разбор и для эталона (шаблона), и для экземпляра клиента:
// любое расхождение в правилах извлечения обернулось бы ложным отличием.
// Почему не extract-text.ts: тот склеивает весь текст в строку для поиска дат,
// а сверке нужны границы абзацев и ячеек, и ей нельзя брать в текст
// удалённое рецензентом и коды полей (instrText вроде «PAGE \* MERGEFORMAT»).

import type { Element } from '@xmldom/xmldom';
import { attr, childElements, descendants, parseXml, readXmlPart } from './xml.js';
import { inspectDocx, type DocxPurpose } from './inspect.js';
import { docxError, type ZipEntry } from './zip.js';

export type BlockPart = 'body' | 'header' | 'footer' | 'footnote' | 'endnote';

export interface TextBlock {
  readonly part: BlockPart;
  readonly kind: 'paragraph' | 'cell';
  readonly text: string;
}

export interface TrackedChange {
  readonly kind: 'insert' | 'delete';
  readonly author: string | null;
  readonly date: string | null;
  readonly text: string;
}

export interface ReviewComment {
  readonly author: string | null;
  readonly date: string | null;
  readonly text: string;
}

export interface DocxContent {
  readonly blocks: readonly TextBlock[];
  readonly changes: readonly TrackedChange[];
  readonly comments: readonly ReviewComment[];
  readonly macros: boolean;
  readonly externalTargets: readonly string[];
}

/** DOM строится в памяти целиком; основной текст договора крупнее 20 МБ — это не договор. */
const MAX_PART_BYTES = 20 * 1024 * 1024;
const MAX_CHANGES = 1000;

// Свойства и служебные элементы: текста в них нет, а есть история форматирования.
const SKIP = new Set(['pPr', 'rPr', 'sectPr', 'tblPr', 'trPr', 'tcPr', 'instrText', 'delText', 'fldData',
  'footnoteReference', 'endnoteReference', 'commentReference', 'bookmarkStart', 'bookmarkEnd']);

interface Ctx { changes: TrackedChange[] }

function change(ctx: Ctx, kind: TrackedChange['kind'], el: Element, text: string): void {
  if (ctx.changes.length < MAX_CHANGES && text.trim()) {
    ctx.changes.push({ kind, author: attr(el, 'author'), date: attr(el, 'date'), text });
  }
}

/**
 * Текст внутри абзаца. Текстовые поля (надписи) уходят отдельными абзацами в
 * boxes; из mc:AlternateContent берём только первый вариант — во втором Word
 * хранит ту же надпись для старых версий, и текст удвоился бы.
 */
function inline(node: Element, ctx: Ctx, boxes: Element[]): string {
  let out = '';
  for (const el of childElements(node)) {
    const name = el.localName ?? '';
    if (SKIP.has(name)) continue;
    if (name === 't') out += el.textContent ?? '';
    else if (name === 'tab' || name === 'ptab') out += '\t';
    else if (name === 'br' || name === 'cr') out += '\n';
    else if (name === 'noBreakHyphen') out += '-';
    else if (name === 'del' || name === 'moveFrom') {
      change(ctx, 'delete', el, descendants(el, 'delText').map((t) => t.textContent ?? '').join('')
        + descendants(el, 't').map((t) => t.textContent ?? '').join(''));
    } else if (name === 'ins' || name === 'moveTo') {
      const text = inline(el, ctx, boxes);
      change(ctx, 'insert', el, text);
      out += text;
    } else if (name === 'AlternateContent') {
      const choice = childElements(el, 'Choice')[0];
      if (choice) out += inline(choice, ctx, boxes);
    } else if (name === 'txbxContent') boxes.push(el);
    else out += inline(el, ctx, boxes);
  }
  return out;
}

function paragraphs(p: Element, part: BlockPart, ctx: Ctx): TextBlock[] {
  const boxes: Element[] = [];
  const text = inline(p, ctx, boxes);
  const own: TextBlock[] = text.trim() ? [{ part, kind: 'paragraph', text }] : [];
  return [...own, ...boxes.flatMap((box) => blocksOf(box, part, ctx))];
}

/** Ячейка таблицы — один блок: реквизиты сторон обычно и лежат по ячейке на сторону. */
function tableBlocks(tbl: Element, part: BlockPart, ctx: Ctx): TextBlock[] {
  const out: TextBlock[] = [];
  for (const tr of childElements(tbl, 'tr')) {
    for (const tc of childElements(tr, 'tc')) {
      const text = blocksOf(tc, part, ctx).map((b) => b.text).join('\n');
      if (text.trim()) out.push({ part, kind: 'cell', text });
    }
  }
  return out;
}

function blocksOf(container: Element, part: BlockPart, ctx: Ctx): TextBlock[] {
  return childElements(container).flatMap((el) => {
    if (el.localName === 'p') return paragraphs(el, part, ctx);
    if (el.localName === 'tbl') return tableBlocks(el, part, ctx);
    if (el.localName === 'sdt') return childElements(el, 'sdtContent').flatMap((c) => blocksOf(c, part, ctx));
    if (el.localName === 'customXml' || el.localName === 'body') return blocksOf(el, part, ctx);
    return [];
  });
}

function partRoot(buf: Buffer, entry: ZipEntry): Element {
  if (entry.uncompressedSize > MAX_PART_BYTES) throw docxError('too_large_unpacked');
  const root = parseXml(readXmlPart(buf, entry)).documentElement;
  if (!root) throw docxError('damaged');
  return root;
}

/** Колонтитулы бывают у каждого раздела свои, но чаще одинаковые — повторы убираем. */
function uniqueBlocks(blocks: TextBlock[]): TextBlock[] {
  const seen = new Set<string>();
  return blocks.filter((b) => {
    const key = b.text.trim();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Текст сносок (word/footnotes.xml) и концевых сносок (word/endnotes.xml) по
 * порядку. Жучок №223: сверка их не видела — клиент мог переписать условие в
 * сноске, и «соответствует». Служебные заметки Word (разделитель, продолжение)
 * текста не несут — берём только обычные. Правки рецензирования в сносках идут
 * в общий список правок.
 */
function notes(buf: Buffer, entry: ZipEntry | undefined, part: 'footnote' | 'endnote', ctx: Ctx): TextBlock[] {
  if (!entry) return [];
  return childElements(partRoot(buf, entry), part)
    .filter((note) => { const type = attr(note, 'type'); return !type || type === 'normal'; })
    .flatMap((note) => blocksOf(note, part, ctx));
}

function comments(buf: Buffer, entry: ZipEntry | undefined): ReviewComment[] {
  if (!entry) return [];
  return childElements(partRoot(buf, entry), 'comment').map((c) => ({
    author: attr(c, 'author'),
    date: attr(c, 'date'),
    text: blocksOf(c, 'body', { changes: [] }).map((b) => b.text).join('\n'),
  })).filter((c) => c.text.trim());
}

/** Текст документа для сверки. Бросает DocxError с человеческим сообщением. */
export function docxContent(buf: Buffer, purpose: DocxPurpose = 'check'): DocxContent {
  const info = inspectDocx(buf, purpose);
  const ctx: Ctx = { changes: [] };
  const entry = (name: string) => {
    const found = info.entries.get(name);
    if (!found) throw docxError('damaged');
    return found;
  };
  const body = blocksOf(partRoot(buf, entry(info.mainPart)), 'body', ctx);
  const side = (parts: readonly string[], part: BlockPart) =>
    uniqueBlocks(parts.flatMap((name) => blocksOf(partRoot(buf, entry(name)), part, ctx)));
  const optional = (name: string | null) => (name ? entry(name) : undefined);
  return {
    blocks: [...body, ...side(info.headerParts, 'header'), ...side(info.footerParts, 'footer'),
      ...notes(buf, optional(info.footnotesPart), 'footnote', ctx), ...notes(buf, optional(info.endnotesPart), 'endnote', ctx)],
    changes: ctx.changes,
    comments: comments(buf, optional(info.commentsPart)),
    macros: info.macros,
    externalTargets: info.externalTargets,
  };
}
