// Результат сверки: его хранит document_comparisons и рисует окно отличий.

import type { BlockPart, TextBlock } from '../docx/text.js';
import type { WordSegment } from './align.js';
import type { ValueMismatch } from './values.js';

/** Версия алгоритма: сохранённая сверка помнит, чем её считали. */
export const COMPARE_ENGINE_VERSION = 'compare-1';
export const MAX_FINDINGS = 300;

/*
 * Пределы сверки. Сверка идёт синхронно в процессе API: жадное выравнивание
 * при непохожем документе — это абзацы эталона × абзацы документа, а pdf.js
 * читает страницы по одной. Было: пределов не было, и тысячестраничный PDF или
 * выгрузка на десятки тысяч абзацев держали сервер (аудит 16.10.2026). Стало:
 * больше — «сверка невозможна» с причиной. Договор и в 50 страниц укладывается
 * в несколько сотен абзацев: пределы взяты с запасом на десятикратный.
 */
export const MAX_COMPARE_BLOCKS = 5000;
export const MAX_PDF_PAGES = 300;
/** Ниже этого покрытия документ «не похож ни на один шаблон». */
export const MIN_COVERAGE = 0.5;

export type CompareVerdict = 'match' | 'differs' | 'unrelated' | 'impossible';
export type FindingType = 'changed' | 'added' | 'removed' | 'value' | 'revision' | 'comment';

export interface CompareFinding {
  readonly type: FindingType;
  readonly part: BlockPart;
  /** Абзац эталона (для изменённых и удалённых). */
  readonly reference?: string;
  /** Абзац документа (для изменённых и добавленных). */
  readonly document?: string;
  readonly words?: readonly WordSegment[];
  readonly field?: ValueMismatch;
  /** Правка рецензирования или комментарий: кто и когда. */
  readonly author?: string | null;
  readonly date?: string | null;
  readonly text?: string;
}

export interface CompareFlags {
  readonly pdf: boolean;
  readonly ocr: boolean;
  readonly macros: boolean;
  readonly externalLinks: readonly string[];
  /** Документ слишком непохож — выравнивание жадное, отличия приблизительные. */
  readonly approximate: boolean;
}

export interface CompareResult {
  readonly engineVersion: string;
  readonly verdict: CompareVerdict;
  /** «соответствует», «есть отличия: 3 (изменено 2, добавлено 1)» и т. п. */
  readonly summary: string;
  readonly coverage: number;
  /** Эталон, с которым сверяли (id кандидата), — null, если не нашёлся. */
  readonly referenceId: string | null;
  readonly counts: Readonly<Record<FindingType, number>>;
  readonly findings: readonly CompareFinding[];
  readonly truncated: boolean;
  readonly flags: CompareFlags;
  readonly notes: readonly string[];
}

/** Кандидат в эталоны: редакция карточки или действующий шаблон того же типа. */
export interface ReferenceCandidate {
  readonly id: string;
  readonly kind: 'edition' | 'template';
  /** Текст шаблона с тегами {{…}} — docxContent(шаблон).blocks. */
  readonly blocks: readonly TextBlock[];
  /** Ожидаемые значения полей: снимок редакции или значения карточки сейчас. */
  readonly expected?: ReadonlyMap<string, string | null>;
}
