// Выбор эталона и сборка итога сверки: вердикт, счётчики, пометки.

import { t } from '@avateam/shared';
import { coverage, referenceBlocks, shingles, type Block } from './blocks.js';
import {
  COMPARE_ENGINE_VERSION, MAX_FINDINGS, MIN_COVERAGE,
  type CompareFinding, type CompareFlags, type CompareResult, type FindingType, type ReferenceCandidate,
} from './types.js';

export interface ChosenReference {
  readonly candidate: ReferenceCandidate;
  readonly blocks: readonly Block[];
  readonly coverage: number;
}

/**
 * Эталон для документа: сначала редакция карточки с лучшим совпадением —
 * экземпляр клиента чаще всего и есть наш сформированный договор; если ни одна
 * редакция не похожа, — действующий шаблон того же типа с наибольшим покрытием
 * по шинглам из трёх слов. Возвращает лучшего кандидата даже ниже порога:
 * его покрытие нужно для вердикта «не похож ни на один шаблон».
 */
export function chooseReference(candidates: readonly ReferenceCandidate[], doc: ReadonlySet<string>): ChosenReference | null {
  const scored = candidates.map((candidate) => {
    const blocks = referenceBlocks(candidate.blocks, candidate.expected);
    return { candidate, blocks, coverage: coverage(shingles(blocks.filter((b) => b.part === 'body')), doc) };
  });
  const best = (kind: ReferenceCandidate['kind']) => scored
    .filter((s) => s.candidate.kind === kind)
    .reduce<typeof scored[number] | null>((top, s) => (!top || s.coverage > top.coverage ? s : top), null);
  const edition = best('edition');
  if (edition && edition.coverage >= MIN_COVERAGE) return edition;
  const template = best('template');
  if (template && template.coverage >= MIN_COVERAGE) return template;
  const fallback = [edition, template].filter((s): s is NonNullable<typeof s> => s !== null);
  return [...fallback].sort((a, b) => b.coverage - a.coverage)[0] ?? null;
}

const TYPE_WORDS: Record<FindingType, string> = {
  changed: 'изменено', added: 'добавлено', removed: 'удалено',
  value: 'значений полей', revision: 'правок рецензирования', comment: 'комментариев',
};

const EMPTY_COUNTS: Record<FindingType, number> = { changed: 0, added: 0, removed: 0, value: 0, revision: 0, comment: 0 };

export const NO_FLAGS: CompareFlags = { pdf: false, ocr: false, macros: false, externalLinks: [], approximate: false };

function notesOf(flags: CompareFlags): string[] {
  const notes = ['Подписи, печати и оформление (шрифты, отступы) не сверяются — только текст.'];
  if (flags.ocr) notes.push('Текст PDF распознан со скана — возможны ложные отличия.');
  if (flags.approximate) notes.push('Документ сильно отличается от эталона — список отличий приблизительный.');
  if (flags.macros) notes.push('В документе есть макросы. Не открывайте его с включёнными макросами.');
  if (flags.externalLinks.length) notes.push(`Документ ссылается на внешние файлы: ${flags.externalLinks.slice(0, 3).join('; ')}.`);
  return notes;
}

interface ResultInput {
  readonly findings: readonly CompareFinding[];
  readonly coverage: number;
  readonly referenceId: string | null;
  readonly flags: CompareFlags;
}

/** Итог сверки. Находок храним не больше 300, но считаем все. */
export function buildResult(input: ResultInput): CompareResult {
  const counts = { ...EMPTY_COUNTS };
  for (const f of input.findings) counts[f.type] += 1;
  const total = input.findings.length;
  const unrelated = input.referenceId === null || input.coverage < MIN_COVERAGE;
  // Защита от fail-open (#483): незавершённая/приблизительная сверка без найденных
  // отличий никогда не должна выдавать ложное «соответствует».
  if (!unrelated && total === 0 && input.flags.approximate) {
    return impossibleResult(
      t('не удалось завершить точную сверку — проверьте документ вручную'),
      input.flags,
      { coverage: input.coverage, referenceId: input.referenceId },
    );
  }
  const verdict = unrelated ? 'unrelated' : total === 0 ? 'match' : 'differs';
  const parts = (Object.keys(TYPE_WORDS) as FindingType[]).filter((t) => counts[t] > 0).map((t) => `${TYPE_WORDS[t]} ${counts[t]}`);
  const summary = verdict === 'unrelated' ? 'не похож ни на один шаблон'
    : verdict === 'match' ? 'соответствует' : `есть отличия: ${total} (${parts.join(', ')})`;
  return {
    engineVersion: COMPARE_ENGINE_VERSION, verdict, summary,
    coverage: Math.round(input.coverage * 10_000) / 10_000,
    referenceId: input.referenceId,
    counts: unrelated ? EMPTY_COUNTS : counts,
    findings: unrelated ? [] : input.findings.slice(0, MAX_FINDINGS),
    truncated: !unrelated && total > MAX_FINDINGS,
    flags: input.flags,
    notes: notesOf(input.flags),
  };
}

/** «Сверка невозможна»: скан, .doc, пароль, повреждённый файл — с причиной для человека. */
export function impossibleResult(
  reason: string,
  flags: CompareFlags = NO_FLAGS,
  context?: { readonly coverage?: number; readonly referenceId?: string | null },
): CompareResult {
  return {
    engineVersion: COMPARE_ENGINE_VERSION, verdict: 'impossible', summary: `сверка невозможна: ${reason}`,
    coverage: Math.round((context?.coverage ?? 0) * 10_000) / 10_000,
    referenceId: context?.referenceId ?? null,
    counts: EMPTY_COUNTS, findings: [], truncated: false, flags, notes: [reason],
  };
}
