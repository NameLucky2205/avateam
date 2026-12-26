// Сверка .docx с эталоном: какие пункты изменены, добавлены, удалены, какие
// значения полей расходятся, какие правки рецензирования и комментарии
// оставлены в документе.
//
// Тело, верхние и нижние колонтитулы, сноски и концевые сноски выравниваются
// раздельно: шапка «Договор № …» на каждой странице не должна «сдвигать»
// пункты тела, а текст сноски — сливаться с пунктом, к которому она относится.

import { documentBlocks, shingles, type Block } from './blocks.js';
import { alignBlocks, pairHunk, wordDiff } from './align.js';
import { valueMismatches } from './values.js';
import { buildResult, chooseReference, impossibleResult } from './result.js';
import type { BlockPart, DocxContent } from '../docx/text.js';
import { MAX_COMPARE_BLOCKS, type CompareFinding, type CompareFlags, type CompareResult, type ReferenceCandidate } from './types.js';

const PARTS: readonly BlockPart[] = ['body', 'header', 'footer', 'footnote', 'endnote'];

interface PartResult { findings: CompareFinding[]; approximate: boolean }

function comparePart(ref: readonly Block[], doc: readonly Block[], expected: ReadonlyMap<string, string | null>): PartResult {
  const { pairs, hunks, approximate } = alignBlocks(ref, doc, expected);
  const findings: CompareFinding[] = [];
  // Находки по месту в документе: изменения и значения — в порядке абзацев эталона.
  const byRef = new Map<number, CompareFinding[]>();
  const push = (at: number, f: CompareFinding) => byRef.set(at, [...(byRef.get(at) ?? []), f]);
  for (const pair of pairs) {
    for (const field of valueMismatches(pair.values, expected)) {
      push(pair.ref, { type: 'value', part: ref[pair.ref]!.part, field, reference: ref[pair.ref]!.text, document: doc[pair.doc]!.text });
    }
  }
  for (const hunk of hunks) {
    const paired = pairHunk(hunk, ref, doc);
    const pairedRefs = new Set(paired.map(([r]) => r));
    const pairedDocs = new Set(paired.map(([, d]) => d));
    const anchor = hunk.refs[0] ?? pairs.filter((p) => p.doc < (hunk.docs[0] ?? 0)).at(-1)?.ref ?? -1;
    for (const [r, d] of paired) {
      push(r, { type: 'changed', part: ref[r]!.part, reference: ref[r]!.text, document: doc[d]!.text, words: wordDiff(ref[r]!, doc[d]!, expected) });
    }
    for (const r of hunk.refs) if (!pairedRefs.has(r)) push(r, { type: 'removed', part: ref[r]!.part, reference: ref[r]!.text });
    for (const d of hunk.docs) if (!pairedDocs.has(d)) push(anchor, { type: 'added', part: doc[d]!.part, document: doc[d]!.text });
  }
  for (const at of [...byRef.keys()].sort((a, b) => a - b)) findings.push(...byRef.get(at)!);
  return { findings, approximate };
}

function reviewFindings(content: DocxContent): CompareFinding[] {
  return [
    ...content.changes.map((c): CompareFinding => ({
      type: 'revision', part: 'body', author: c.author, date: c.date,
      text: `${c.kind === 'insert' ? 'Вставлено' : 'Удалено'}: ${c.text}`,
    })),
    ...content.comments.map((c): CompareFinding => ({ type: 'comment', part: 'body', author: c.author, date: c.date, text: c.text })),
  ];
}

/** Сверить разобранный .docx с лучшим из кандидатов в эталоны. */
export function compareDocx(content: DocxContent, candidates: readonly ReferenceCandidate[]): CompareResult {
  const doc = documentBlocks(content.blocks);
  const flags: CompareFlags = {
    pdf: false, ocr: false, macros: content.macros, externalLinks: content.externalTargets, approximate: false,
  };
  if (!doc.some((b) => b.part === 'body')) return impossibleResult('в документе нет текста', flags);
  if (doc.length > MAX_COMPARE_BLOCKS) {
    return impossibleResult(`в документе больше ${MAX_COMPARE_BLOCKS} абзацев — приложите только сам договор`, flags);
  }
  // Эталон за пределом выравнивать так же долго: такие кандидаты не участвуют.
  const usable = candidates.filter((c) => c.blocks.length <= MAX_COMPARE_BLOCKS);
  const chosen = chooseReference(usable, shingles(doc.filter((b) => b.part === 'body')));
  if (!chosen) return buildResult({ findings: [], coverage: 0, referenceId: null, flags });
  const expected = chosen.candidate.expected ?? new Map<string, string | null>();
  const parts = PARTS.map((part) => comparePart(chosen.blocks.filter((b) => b.part === part), doc.filter((b) => b.part === part), expected));
  return buildResult({
    findings: [...parts.flatMap((p) => p.findings), ...reviewFindings(content)],
    coverage: chosen.coverage,
    referenceId: chosen.candidate.id,
    flags: { ...flags, approximate: parts.some((p) => p.approximate) },
  });
}
