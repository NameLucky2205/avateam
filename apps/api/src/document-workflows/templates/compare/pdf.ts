// Сверка PDF: у PDF нет абзацев, есть строки на странице. Поэтому эталон и
// документ сравниваются сплошным потоком слов, а отличия потом раскладываются
// обратно по пунктам эталона.
//
// Подготовка текста PDF: склеиваем перенос «-\n», выкидываем «стр. N из M»,
// номера страниц и строки, повторяющиеся на каждой странице (колонтитулы), —
// если такой строки нет в самом эталоне. Скан без текстового слоя сверить
// нельзя, и это говорится прямо. Текст извлекает extract-text.ts (pdf.js).

import { diffArrays } from 'diff';
import { t } from '@avateam/shared';
import { PDF_PAGE_LIMIT_ERROR, textFromPdf } from '../../../files/extract-text.js';
import { MAX_WINDOW_TOKENS, referenceBlocks, shingles, type Block } from './blocks.js';
import type { WordSegment } from './align.js';
import { buildResult, chooseReference, impossibleResult, NO_FLAGS } from './result.js';
import { stripNumbering, tokenize, tokensKey, type Token } from './tokens.js';
import { valueMismatches } from './values.js';
import { MAX_PDF_PAGES, MIN_COVERAGE, type CompareFinding, type CompareResult, type ReferenceCandidate } from './types.js';

/** Меньше стольких знаков текста — это скан, а не документ из Word. */
export const MIN_PDF_TEXT = 200;
const REPEATED = 3;
const PAGE_LINE = /^\s*(?:(?:стр\.?|страница|page)\s*)?-?\s*\d{1,4}\s*-?(?:\s*(?:из|of|\/)\s*\d{1,4})?\s*$/i;
const OCR_PRODUCERS = /FineReader|Tesseract|OCRmyPDF|Paper Capture|GlyphLessFont|ABBYY/i;

/** Строки PDF без колонтитулов и номеров страниц; keep — строки, которые есть в эталоне. */
export function cleanPdfLines(raw: string, keep: (line: string) => boolean = () => false): string[] {
  const glued: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const prev = glued[glued.length - 1];
    if (prev !== undefined && /[\p{L}]-$/u.test(prev) && /^\s*\p{Ll}/u.test(line)) glued[glued.length - 1] = prev.slice(0, -1) + line.trim();
    else glued.push(line);
  }
  const key = (line: string) => tokensKey(tokenize(line));
  const counts = new Map<string, number>();
  for (const line of glued) counts.set(key(line), (counts.get(key(line)) ?? 0) + 1);
  return glued.filter((line) => line.trim() && !PAGE_LINE.test(line)
    && ((counts.get(key(line)) ?? 0) < REPEATED || line.length > 150 || keep(line)));
}

export type PdfProblem = 'password' | 'damaged' | 'scan' | 'too_long';

export interface PdfText { readonly lines: readonly string[]; readonly ocr: boolean }

const PROBLEM_TEXT: Record<PdfProblem, string> = {
  password: 'PDF защищён паролем — снимите пароль или приложите .docx',
  damaged: 'файл PDF повреждён',
  scan: 'в PDF нет текста (скан) — приложите .docx или PDF, сохранённый из Word',
  too_long: `в PDF больше ${MAX_PDF_PAGES} страниц — приложите .docx или только сам договор`,
};

const readPdfText = (buf: Buffer): Promise<string> => textFromPdf(buf, { maxPages: MAX_PDF_PAGES });

/** Текст PDF или причина, по которой его нет. extract — для тестов. */
export async function pdfText(buf: Buffer, extract: (b: Buffer) => Promise<string> = readPdfText): Promise<PdfText | PdfProblem> {
  let raw: string;
  try {
    raw = await extract(buf);
  } catch (error) {
    const name = (error as { name?: string })?.name;
    if (name === PDF_PAGE_LIMIT_ERROR) return 'too_long';
    return name === 'PasswordException' ? 'password' : 'damaged';
  }
  if (raw.replace(/\s/g, '').length < MIN_PDF_TEXT) return 'scan';
  return { lines: raw.split(/\r?\n/), ocr: OCR_PRODUCERS.test(buf.toString('latin1')) };
}

interface StreamToken extends Token {
  readonly block: number;
  /** Токен значения поля, раскрытого из окна: расхождение в нём — «значение поля», а не правка текста. */
  readonly field?: string;
}

/** Поток эталона: окна с известным значением раскрываются, с неизвестным — остаются окнами. */
function referenceStream(blocks: readonly Block[], expected: ReadonlyMap<string, string | null>): StreamToken[] {
  return blocks.flatMap((block, i) => block.tokens.flatMap((t): StreamToken[] => {
    const value = t.window ? expected.get(t.window.key) : null;
    if (!t.window || !value) return [{ ...t, block: i }];
    return tokenize(value).map((v) => ({ ...v, block: i, field: t.window!.key }));
  }));
}

const textOf = (tokens: readonly Token[]) => tokens.map((t) => t.text).join(' ');

interface Walk {
  readonly buckets: ReadonlyMap<number, readonly WordSegment[]>;
  readonly captured: ReadonlyMap<string, readonly string[]>;
}

/**
 * Пройти изменения потока. Промежуток «удалено одно окно — добавлено до 80
 * слов» — это значение поля, а не отличие; остальное раскладываем по пункту
 * эталона, где оно случилось.
 */
function walkStream(ref: readonly StreamToken[], doc: readonly Token[], changes: ReadonlyArray<{ added: boolean; removed: boolean; count: number }>): Walk {
  const buckets = new Map<number, WordSegment[]>();
  const captured = new Map<string, string[]>();
  let r = 0;
  let d = 0;
  let removed: StreamToken[] = [];
  let added: Token[] = [];
  const flush = () => {
    const only = removed.length === 1 ? removed[0]!.window : undefined;
    const field = removed[0]?.field;
    const inValue = !!field && removed.every((t) => t.field === field) && added.length > 0;
    if (only && added.length <= MAX_WINDOW_TOKENS && (added.length > 0 || only.optional)) {
      captured.set(only.key, [...(captured.get(only.key) ?? []), textOf(added)]);
    } else if (inValue && added.length <= MAX_WINDOW_TOKENS) {
      captured.set(field, [...(captured.get(field) ?? []), textOf(added)]);
    } else if (removed.length || added.length) {
      const at = removed[0]?.block ?? ref[Math.max(0, r - 1)]?.block ?? 0;
      const words = buckets.get(at) ?? [];
      if (removed.length) words.push({ op: 'removed', text: textOf(removed.filter((t) => !t.window)) || '[поле]' });
      if (added.length) words.push({ op: 'added', text: textOf(added) });
      buckets.set(at, words);
    }
    removed = [];
    added = [];
  };
  for (const change of changes) {
    if (change.removed) { removed.push(...ref.slice(r, r + change.count)); r += change.count; continue; }
    if (change.added) { added.push(...doc.slice(d, d + change.count)); d += change.count; continue; }
    flush();
    r += change.count;
    d += change.count;
  }
  flush();
  return { buckets, captured };
}

export interface PdfDiffLimits {
  readonly maxEditLength?: number;
  readonly timeout?: number;
}

/** Сверить строки PDF с эталоном потоком слов. limits — для тестов. */
export function comparePdfLines(
  text: PdfText,
  candidates: readonly ReferenceCandidate[],
  limits: PdfDiffLimits = {},
): CompareResult {
  const flags = { ...NO_FLAGS, pdf: true, ocr: text.ocr };
  const probe = referenceBlocks(candidates.flatMap((c) => c.blocks)).map((b) => b.key);
  const lines = cleanPdfLines(text.lines.join('\n'), (line) => probe.some((k) => k.includes(tokensKey(tokenize(line)))));
  const docTokens = lines.flatMap((line) => stripNumbering(tokenize(line)));
  const docShingles = shingles([{ part: 'body', kind: 'paragraph', text: '', tokens: docTokens, key: '', windows: 0 }]);
  const chosen = chooseReference(candidates, docShingles);
  if (!chosen) return buildResult({ findings: [], coverage: 0, referenceId: null, flags });
  const base = { coverage: chosen.coverage, referenceId: chosen.candidate.id };
  if (chosen.coverage < MIN_COVERAGE) return buildResult({ ...base, findings: [], flags });
  const body = chosen.blocks.filter((b) => b.part === 'body');
  const expected = chosen.candidate.expected ?? new Map<string, string | null>();
  const ref = referenceStream(body, expected);
  const changes = diffArrays(ref, docTokens, {
    comparator: (a: Token, b: Token) => a.norm === b.norm,
    maxEditLength: limits.maxEditLength ?? 5000,
    timeout: limits.timeout ?? 3000,
  });
  if (!changes) {
    // Fail-closed (#483): при таймауте или превышении лимита правок diffArrays
    // возвращает undefined — нельзя выдавать «соответствует».
    return impossibleResult(
      t('слишком много отличий или превышено время сверки PDF — проверьте документ вручную или приложите .docx'),
      { ...flags, approximate: true },
      base,
    );
  }
  const { buckets, captured } = walkStream(ref, docTokens, changes);
  const findings: CompareFinding[] = [
    ...[...buckets].sort(([a], [b]) => a - b).map(([at, words]): CompareFinding =>
      ({ type: 'changed', part: 'body', reference: body[at]?.text ?? '', words })),
    ...valueMismatches(captured, expected).map((field): CompareFinding => ({ type: 'value', part: 'body', field })),
  ];
  return buildResult({ ...base, findings, flags });
}

/** Сверить PDF-файл: извлечь текст и сравнить, либо честно сказать, почему нельзя. */
export async function comparePdf(buf: Buffer, candidates: readonly ReferenceCandidate[],
  extract?: (b: Buffer) => Promise<string>): Promise<CompareResult> {
  const text = await pdfText(buf, extract);
  if (typeof text === 'string') return impossibleResult(PROBLEM_TEXT[text], { ...NO_FLAGS, pdf: true });
  return comparePdfLines(text, candidates);
}
