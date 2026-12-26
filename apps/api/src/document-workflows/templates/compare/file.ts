// Сверка файла, как его прислал клиент: .docx — по абзацам, PDF — потоком
// слов, всё остальное (.doc, RTF, ODT, пароль, мусор) — «сверка невозможна»
// с подсказкой, что сделать.

import { detectFormat, DOCX_SIZE_LIMITS } from '../docx/inspect.js';
import { docxContent } from '../docx/text.js';
import { DocxError } from '../docx/zip.js';
import { compareDocx } from './compare.js';
import { comparePdf } from './pdf.js';
import { impossibleResult, NO_FLAGS } from './result.js';
import type { CompareResult, ReferenceCandidate } from './types.js';

const lower = (text: string): string => text.charAt(0).toLowerCase() + text.slice(1);

export async function compareFile(buf: Buffer, candidates: readonly ReferenceCandidate[],
  extractPdf?: (b: Buffer) => Promise<string>): Promise<CompareResult> {
  if (buf.length > DOCX_SIZE_LIMITS.check) return impossibleResult('файл больше 50 МБ');
  if (detectFormat(buf) === 'pdf') return comparePdf(buf, candidates, extractPdf);
  try {
    return compareDocx(docxContent(buf, 'check'), candidates);
  } catch (error) {
    if (error instanceof DocxError) return impossibleResult(lower(error.message), NO_FLAGS);
    throw error;
  }
}
