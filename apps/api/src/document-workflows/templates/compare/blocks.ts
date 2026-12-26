// Абзацы для сверки и поля-«окна».
//
// Эталон — это текст шаблона, где на месте {{party.inn}} стоит «окно»: в
// экземпляре клиента там может быть любое значение, и абзац всё равно
// совпадает. Значения из окон потом сверяются отдельно (values.ts) — так
// «другой ИНН» становится понятной находкой «значение поля отличается»,
// а не «изменён весь абзац с реквизитами».
//
// Совпадение с окнами ищется динамикой по токенам, а не регулярным выражением:
// абзац с десятком окон против присланного клиентом текста — классический
// путь к катастрофическому перебору в регэкспе. Здесь время — O(длина × длина)
// с жёстким пределом.

import { checkTag } from '../fields.js';
import { stripEmptyOptionalRequisites } from '../docx/dots.js';
import type { TextBlock } from '../docx/text.js';
import { cleanText, stripNumbering, tokenize, tokensKey, type Token } from './tokens.js';

export interface Block {
  readonly part: TextBlock['part'];
  readonly kind: TextBlock['kind'];
  readonly text: string;
  /** Токены без ведущей нумерации. */
  readonly tokens: readonly Token[];
  readonly key: string;
  readonly windows: number;
}

/** Окно — не больше стольких токенов (примерно 400 знаков). */
export const MAX_WINDOW_TOKENS = 80;
const MAX_DP_CELLS = 4_000_000;
const TAG = /\{\{([^{}]{0,200})\}\}/g;

function windowTokens(text: string): Token[] {
  const tokens: Token[] = [];
  let last = 0;
  for (const m of text.matchAll(TAG)) {
    const at = m.index ?? 0;
    const check = checkTag(m[1] ?? '');
    if (!check.ok) continue;   // неверный тег остаётся обычным текстом: шаблон с ним не загрузился бы
    tokens.push(...tokenize(text.slice(last, at), last));
    tokens.push({ text: m[0], norm: `\u0001${check.tag.key}`, start: at, end: at + m[0].length, word: true, window: check.tag });
    last = at + m[0].length;
  }
  return [...tokens, ...tokenize(text.slice(last), last)];
}

function makeBlock(block: TextBlock, tokens: Token[], text: string): Block | null {
  const stripped = stripNumbering(tokens);
  if (!stripped.some((t) => t.word)) return null;   // пустой абзац или одна нумерация
  return {
    part: block.part, kind: block.kind, text, tokens: stripped,
    key: tokensKey(stripped), windows: stripped.filter((t) => t.window).length,
  };
}

/** Абзац шаблона: теги {{…}} становятся окнами. */
export function referenceBlocks(blocks: readonly TextBlock[], expected?: ReadonlyMap<string, string | null>): Block[] {
  return blocks.map((b) => {
    const text = cleanText(expected ? stripEmptyOptionalRequisites(b.text, expected) : b.text);
    return makeBlock(b, windowTokens(text), text);
  }).filter((b): b is Block => b !== null);
}

/** Абзац проверяемого документа — без окон. */
export function documentBlocks(blocks: readonly TextBlock[]): Block[] {
  return blocks.map((b) => {
    const text = cleanText(b.text);
    return makeBlock(b, tokenize(text), text);
  }).filter((b): b is Block => b !== null);
}

export type Captured = ReadonlyMap<string, readonly string[]>;

/** Достижимость: reach[i][j] — первые i токенов эталона совпали с первыми j документа. */
function reachTable(ref: readonly Token[], doc: readonly Token[]): Uint8Array | null {
  const m = ref.length;
  const n = doc.length;
  const w = n + 1;
  const reach = new Uint8Array((m + 1) * w);
  reach[0] = 1;
  const prefix = new Int32Array(w + 1);
  for (let i = 0; i < m; i++) {
    const t = ref[i]!;
    const row = i * w;
    const next = row + w;
    let any = false;
    if (t.window) {
      for (let j = 0; j <= n; j++) prefix[j + 1] = prefix[j]! + reach[row + j]!;
      const min = t.window.optional ? 0 : 1;
      for (let j = 0; j <= n; j++) {
        const lo = Math.max(0, j - MAX_WINDOW_TOKENS);
        const hi = j - min;
        if (hi >= lo && prefix[hi + 1]! - prefix[lo]! > 0) { reach[next + j] = 1; any = true; }
      }
    } else {
      for (let j = 0; j < n; j++) {
        if (reach[row + j] && doc[j]!.norm === t.norm) { reach[next + j + 1] = 1; any = true; }
      }
    }
    if (!any) return null;
  }
  return reach[m * w + n] ? reach : null;
}

/**
 * Совпадает ли абзац документа с абзацем эталона с учётом окон. Возвращает
 * значения окон (исходный текст документа) или null, если не совпадает.
 */
/**
 * Окно с известным значением: если документ на этом месте содержит ровно его,
 * граница окна берётся по нему. Два окна подряд («г. {{doc.city}}
 * {{doc.date_quoted}}») иначе делились наугад: городу доставалось «Москва
 * «13» октября 2026 г», дате — одна точка, и собственная редакция договора
 * сверялась как «есть отличия».
 */
function expectedFrom(doc: readonly Token[], j: number, want: readonly string[]): number | null {
  const from = j - want.length;
  if (!want.length || from < 0) return null;
  for (let k = 0; k < want.length; k++) if (doc[from + k]!.norm !== want[k]) return null;
  return from;
}

const NO_EXPECTED: ReadonlyMap<string, string | null> = new Map();

export function matchWindows(ref: Block, doc: Block,
  expected: ReadonlyMap<string, string | null> = NO_EXPECTED): Captured | null {
  if (ref.windows === 0) return ref.key === doc.key ? new Map() : null;
  const r = ref.tokens;
  const d = doc.tokens;
  if ((r.length + 1) * (d.length + 1) > MAX_DP_CELLS) return null;
  const reach = reachTable(r, d);
  if (!reach) return null;
  const w = d.length + 1;
  const captured = new Map<string, string[]>();
  let j = d.length;
  for (let i = r.length; i > 0; i--) {
    const t = r[i - 1]!;
    if (!t.window) { j -= 1; continue; }
    const min = t.window.optional ? 0 : 1;
    const want = expected.get(t.window.key);
    const wantNorms = want ? tokenize(want).map((x) => x.norm) : [];
    let exact = wantNorms.length ? expectedFrom(d, j, wantNorms) : null;
    /*
     * Общая точка: значение кончается точкой («… руб.», «20 октября 2026 г.»),
     * и шаблон ставит точку сразу за полем — при заполнении две точки сходятся
     * в одну (docx/dots.ts, GitLab #124). Тогда в документе значение без своей
     * точки, а точку забрал текст шаблона. Без этой поправки граница окна
     * бралась наугад, и собственная редакция сверялась как «есть отличия».
     */
    const next = r[i];
    const sharedDot = exact == null && wantNorms.length > 1 && !next?.window
      && next?.norm === '.' && wantNorms[wantNorms.length - 1] === '.' && d[j]?.norm === '.';
    if (sharedDot) exact = expectedFrom(d, j, wantNorms.slice(0, -1));
    let from = exact != null && reach[(i - 1) * w + exact] ? exact : j - min;
    if (from !== exact) {
      while (from >= Math.max(0, j - MAX_WINDOW_TOKENS) && !reach[(i - 1) * w + from]) from -= 1;
    }
    // Общую точку значение тоже получает: сверяется оно целиком, с точкой.
    const end = sharedDot && from === exact ? d[j]!.end : d[j - 1]?.end;
    const value = from < j ? doc.text.slice(d[from]!.start, end) : '';
    captured.set(t.window.key, [value, ...(captured.get(t.window.key) ?? [])]);
    j = from;
  }
  return captured;
}

function wordCounts(tokens: readonly Token[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const t of tokens) if (t.word && !t.window) counts.set(t.norm, (counts.get(t.norm) ?? 0) + 1);
  return counts;
}

/**
 * Похожесть абзацев (коэффициент Дайса по словам). Окно эталона засчитывается
 * за одно слово документа, оставшееся без пары: в «ИНН {{party.inn}}» против
 * «ИНН 7701234567» оба слова на месте.
 */
export function similarity(ref: Block, doc: Block): number {
  const a = wordCounts(ref.tokens);
  const b = wordCounts(doc.tokens);
  let common = 0;
  for (const [word, count] of a) common += Math.min(count, b.get(word) ?? 0);
  const sizeA = [...a.values()].reduce((s, n) => s + n, 0) + ref.windows;
  const sizeB = [...b.values()].reduce((s, n) => s + n, 0);
  if (sizeA + sizeB === 0) return 1;
  const matched = common + Math.min(ref.windows, sizeB - common);
  return (2 * matched) / (sizeA + sizeB);
}

/** Шинглы из трёх слов подряд; окно разрывает цепочку — значения в нём любые. */
export function shingles(blocks: readonly Block[]): Set<string> {
  const out = new Set<string>();
  let run: string[] = [];
  for (const t of blocks.flatMap((b) => b.tokens)) {
    if (t.window) { run = []; continue; }
    if (!t.word) continue;
    run.push(t.norm);
    if (run.length >= 3) out.add(run.slice(-3).join(' '));
  }
  return out;
}

/** Какая доля шинглов эталона нашлась в документе. */
export function coverage(reference: ReadonlySet<string>, document: ReadonlySet<string>): number {
  if (reference.size === 0) return 0;
  let found = 0;
  for (const s of reference) if (document.has(s)) found += 1;
  return found / reference.size;
}
