// Выравнивание абзацев эталона и документа и пословные отличия внутри пары.
//
// Абзацы выравниваются diffArrays (jsdiff) со своим равенством: совпадение
// нормализованного текста или совпадение с окнами полей. Несовпавшие подряд
// абзацы разбираются на пары «изменён пункт» по похожести слов (Дайс ≥ 0,5),
// остальное — «удалён» и «добавлен». У алгоритма есть предел правок и времени:
// документ, не похожий на эталон, не должен держать сервер минутами — тогда
// выравнивание жадное и помечается как приблизительное.

import { diffArrays, type ChangeObject } from 'diff';
import { templateFieldByKey } from '@avateam/shared';
import { matchWindows, similarity, type Block, type Captured } from './blocks.js';
import { tokenize, type Token } from './tokens.js';

export interface Pair { readonly ref: number; readonly doc: number; readonly values: Captured }
export interface Hunk { readonly refs: readonly number[]; readonly docs: readonly number[] }
export interface Alignment { readonly pairs: readonly Pair[]; readonly hunks: readonly Hunk[]; readonly approximate: boolean }

export const PAIR_THRESHOLD = 0.5;
const MAX_EDIT_LENGTH = 2000;
const TIMEOUT_MS = 2000;
const MAX_PAIRING_CELLS = 2500;

type Matcher = (r: number, d: number) => Captured | null;

// Каждая пара экономит две правки. Считаем даже повторные ключи и все
// окна возможными парами, чтобы пропустить только заведомо слишком длинный diff.
function exceedsEditLimit(ref: readonly Block[], doc: readonly Block[]): boolean {
  if (Math.abs(ref.length - doc.length) > MAX_EDIT_LENGTH) return true;
  if (ref.length + doc.length <= MAX_EDIT_LENGTH) return false;
  const keys = new Set(doc.map((block) => block.key));
  let possible = 0;
  for (const block of ref) if (block.windows || keys.has(block.key)) possible++;
  return ref.length + doc.length - 2 * possible > MAX_EDIT_LENGTH;
}

/** Разложить изменения jsdiff на совпавшие пары и промежутки между ними. */
function collect(changes: ChangeObject<number[]>[], match: Matcher): { pairs: Pair[]; hunks: Hunk[] } {
  const pairs: Pair[] = [];
  const hunks: Hunk[] = [];
  let refs: number[] = [];
  let docs: number[] = [];
  let r = 0;
  let d = 0;
  const flush = () => { if (refs.length || docs.length) hunks.push({ refs, docs }); refs = []; docs = []; };
  for (const change of changes) {
    if (change.removed) { for (let k = 0; k < change.count; k++) refs.push(r++); continue; }
    if (change.added) { for (let k = 0; k < change.count; k++) docs.push(d++); continue; }
    flush();
    for (let k = 0; k < change.count; k++) { pairs.push({ ref: r, doc: d, values: match(r, d) ?? new Map() }); r++; d++; }
  }
  flush();
  return { pairs, hunks };
}

// Для окон нельзя искать совпадения по ключу. Ограничиваем и число
// кандидатов на окно, и суммарный размер таблиц по всему запасному проходу.
const WINDOW_LOOKAHEAD = 16;
const MAX_FALLBACK_CELLS = 4_000_000;

function greedy(ref: readonly Block[], doc: readonly Block[], match: Matcher): { pairs: Pair[]; hunks: Hunk[] } {
  let cells = MAX_FALLBACK_CELLS;
  const candidate = (r: number, d: number): Pair | null => {
    if (ref[r]!.windows) {
      const cost = (ref[r]!.tokens.length + 1) * (doc[d]!.tokens.length + 1);
      if (cost > cells) return null;
      cells -= cost;
    }
    const values = match(r, d);
    return values && { ref: r, doc: d, values };
  };

  // Сохраняем общий конец даже после большой вставки перед полем.
  let refEnd = ref.length;
  let docEnd = doc.length;
  const tail: Pair[] = [];
  while (refEnd && docEnd) {
    const pair = candidate(refEnd - 1, docEnd - 1);
    if (!pair) break;
    tail.push(pair);
    refEnd--;
    docEnd--;
  }

  // Позиции одного текста храним в обратном порядке. Каждую снимаем
  // со стека не более одного раза, даже если в эталоне много повторов.
  const positions = new Map<string, number[]>();
  for (let k = docEnd - 1; k >= 0; k--) {
    const key = doc[k]!.key;
    const indexes = positions.get(key) ?? [];
    indexes.push(k);
    positions.set(key, indexes);
  }

  const pairs: Pair[] = [];
  const hunks: Hunk[] = [];
  let d = 0;
  let pendingRefs: number[] = [];
  for (let r = 0; r < refEnd; r++) {
    const block = ref[r]!;
    let found: Pair | null = null;
    if (block.windows) {
      const stop = Math.min(docEnd, d + WINDOW_LOOKAHEAD);
      for (let k = d; k < stop && !found; k++) found = candidate(r, k);
    } else {
      const indexes = positions.get(block.key);
      while (indexes?.length && indexes[indexes.length - 1]! < d) indexes.pop();
      const k = indexes?.pop();
      if (k !== undefined) found = candidate(r, k);
    }
    if (!found) { pendingRefs.push(r); continue; }
    const docs = Array.from({ length: found.doc - d }, (_, i) => d + i);
    if (pendingRefs.length || docs.length) hunks.push({ refs: pendingRefs, docs });
    pendingRefs = [];
    pairs.push(found);
    d = found.doc + 1;
  }
  const rest = Array.from({ length: docEnd - d }, (_, i) => d + i);
  if (pendingRefs.length || rest.length) hunks.push({ refs: pendingRefs, docs: rest });
  pairs.push(...tail.reverse());
  return { pairs, hunks };
}

export function alignBlocks(ref: readonly Block[], doc: readonly Block[],
  expected: ReadonlyMap<string, string | null> = new Map()): Alignment {
  const match: Matcher = (r, d) => matchWindows(ref[r]!, doc[d]!, expected);
  if (!exceedsEditLimit(ref, doc)) {
    const deadline = Date.now() + TIMEOUT_MS;
    let timedOut = false;
    const changes = diffArrays(ref.map((_, i) => i), doc.map((_, i) => i), {
      comparator: (r: number, d: number) => {
        if (!ref[r]!.windows) return ref[r]!.key === doc[d]!.key;
        // jsdiff проверяет время только между слоями поиска, а один
        // слой может включать тысячи сравнений полей.
        if (Date.now() > deadline) { timedOut = true; return false; }
        return match(r, d) !== null;
      },
      maxEditLength: MAX_EDIT_LENGTH,
      timeout: TIMEOUT_MS,
    });
    if (changes && !timedOut) return { ...collect(changes, match), approximate: false };
  }
  return { ...greedy(ref, doc, match), approximate: true };
}

/**
 * Пары «изменён пункт» внутри промежутка: монотонное сопоставление с
 * наибольшей суммарной похожестью (порядок пунктов не переставляется).
 */
export function pairHunk(hunk: Hunk, ref: readonly Block[], doc: readonly Block[]): Array<[number, number]> {
  const R = hunk.refs.length;
  const D = hunk.docs.length;
  if (!R || !D || R * D > MAX_PAIRING_CELLS) return [];
  const sim = (i: number, j: number) => similarity(ref[hunk.refs[i]!]!, doc[hunk.docs[j]!]!);
  const best = Array.from({ length: R + 1 }, () => new Float64Array(D + 1));
  for (let i = 1; i <= R; i++) {
    for (let j = 1; j <= D; j++) {
      const s = sim(i - 1, j - 1);
      const take = s >= PAIR_THRESHOLD ? best[i - 1]![j - 1]! + s : -1;
      best[i]![j] = Math.max(best[i - 1]![j]!, best[i]![j - 1]!, take);
    }
  }
  const pairs: Array<[number, number]> = [];
  for (let i = R, j = D; i > 0 && j > 0;) {
    if (best[i]![j] === best[i - 1]![j]) i--;
    else if (best[i]![j] === best[i]![j - 1]) j--;
    else { pairs.unshift([hunk.refs[i - 1]!, hunk.docs[j - 1]!]); i--; j--; }
  }
  return pairs;
}

export interface WordSegment { readonly op: 'same' | 'removed' | 'added'; readonly text: string }

/** Окно эталона для показа: известное значение или подпись поля в скобках. */
function expandWindows(block: Block, expected: ReadonlyMap<string, string | null>): { tokens: Token[]; text: string } {
  let text = '';
  const tokens: Token[] = [];
  for (const [i, t] of block.tokens.entries()) {
    // Между токенами в исходном тексте только пробелы — их и переносим.
    text += i > 0 ? block.text.slice(block.tokens[i - 1]!.end, t.start) : '';
    if (!t.window) { tokens.push({ ...t, start: text.length, end: text.length + t.text.length }); text += t.text; continue; }
    const value = expected.get(t.window.key);
    const shown = value ?? `[${templateFieldByKey(t.window.key)?.short ?? t.window.key}]`;
    const sub = value ? tokenize(value, text.length) : [{ ...t, text: shown, start: text.length, end: text.length + shown.length }];
    tokens.push(...sub);
    text += shown;
  }
  return { tokens, text };
}

function segmentText(source: string, tokens: readonly Token[]): string {
  const first = tokens[0]!;
  const last = tokens[tokens.length - 1]!;
  const lead = first.start > 0 && /\s/.test(source[first.start - 1] ?? '') ? ' ' : '';
  return lead + source.slice(first.start, last.end);
}

/** Пословные отличия в паре абзацев: на своих токенах, кириллица — словами. */
export function wordDiff(ref: Block, doc: Block, expected: ReadonlyMap<string, string | null>): WordSegment[] {
  const left = expandWindows(ref, expected);
  const changes = diffArrays(left.tokens, [...doc.tokens], {
    comparator: (a: Token, b: Token) => a.norm === b.norm, timeout: 300,
  });
  if (!changes) return [{ op: 'removed', text: left.text }, { op: 'added', text: doc.text }];
  const out: WordSegment[] = [];
  let l = 0;
  let d = 0;
  for (const change of changes) {
    if (change.removed) {
      out.push({ op: 'removed', text: segmentText(left.text, left.tokens.slice(l, l + change.count)) });
      l += change.count;
    } else if (change.added) {
      out.push({ op: 'added', text: segmentText(doc.text, doc.tokens.slice(d, d + change.count)) });
      d += change.count;
    } else {
      out.push({ op: 'same', text: segmentText(doc.text, doc.tokens.slice(d, d + change.count)) });
      l += change.count;
      d += change.count;
    }
  }
  return out;
}
