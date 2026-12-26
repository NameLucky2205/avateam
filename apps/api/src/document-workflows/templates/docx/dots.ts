// Одна точка после подставленного значения, а не две.
//
// Было (GitLab #124, 19.10.2026): «до {{contract.due_date_text}}.» давало
// «до 20 октября 2026 г..», «{{contract.vat_text}}.» — «… руб..». Значения
// дат словами и НДС сами кончаются точкой сокращения, а точка конца фразы
// стоит в тексте шаблона. Шаблоны уже загружены, и юрист вправе поставить
// точку после поля — поэтому лишнюю точку убираем при заполнении.
//
// Как: значение, которое кончается точкой, получает невидимую метку
// (символ из области частного использования Unicode — в тексте договоров его
// не бывает). После заполнения точка сразу за меткой — даже если Word
// разнёс её в соседний фрагмент текста — убирается, а метки стираются.

const MARK = '';
const EMPTY_MARK = '\uE001';
const MARK_THEN_DOT = new RegExp(`${MARK}((?:<[^>]*>)*)\\.(?!\\.)`, 'g');
// Висячая подпись реквизита в конце абзаца сразу перед пустым необязательным полем
// (например, «ИНН 770123456789 КПП {{party.kpp?}}», «Р/с {{party.bank_account?}}»,
// «К/с {{party.bank_corr?}}», «БИК: {{party.bank_bik?}}»). Не трогает середину
// фразы, где за полем ещё есть текст (например, «КПП {{party.kpp?}}, ОГРН …»).
const DANGLING_REQUISITE = /(?:,[\s\u00A0]*|[\s\u00A0]+)?(?:КПП|Р\/с|р\/с|К\/с|к\/с|БИК):?[\s\u00A0]*((?:<(?!\/?w:p\b)[^>]*>)*)\uE001(?=(?:<(?!\/?w:p\b)[^>]*>)*<\/w:p>)/g;
const DANGLING_REQUISITE_TEXT = /(?:,[\s\u00A0]*|[\s\u00A0]+)?(?:КПП|Р\/с|р\/с|К\/с|к\/с|БИК):?[\s\u00A0]*\{\{\s*([a-z0-9_.]+)\?\s*\}\}[\s\u00A0]*$/i;

/** Текст абзаца шаблона для сверки: снимает те же висячие подписи, что и при заполнении. */
export function stripEmptyOptionalRequisites(text: string, expected: ReadonlyMap<string, string | null>): string {
  const m = DANGLING_REQUISITE_TEXT.exec(text);
  if (!m) return text;
  const key = m[1]!;
  if (!expected.has(key) || expected.get(key)) return text;
  return text.slice(0, m.index).trimEnd();
}

/** Значение для подстановки: с меткой, если оно кончается точкой. */
export function markTrailingDot(value: string | undefined): string | undefined {
  return value && value.endsWith('.') ? `${value}${MARK}` : value;
}

/** Метка пустого необязательного поля: после заполнения снимает висячие «КПП », «Р/с », «К/с », «БИК ». */
export function markEmptyOptional(): string {
  return EMPTY_MARK;
}

/** XML части документа после заполнения: точка за меткой и висячие подписи пустых реквизитов убраны, метки стёрты. */
export function collapseMarkedDots(xml: string): string {
  let out = xml;
  if (out.includes(MARK)) out = out.replace(MARK_THEN_DOT, '$1').replaceAll(MARK, '');
  if (out.includes(EMPTY_MARK)) out = out.replace(DANGLING_REQUISITE, '$1').replaceAll(EMPTY_MARK, '');
  return out;
}

interface ZipLike {
  file(name: RegExp): Array<{ name: string; asText(): string }>;
  file(name: string, data: string): unknown;
}

/** Пройти все XML-части Word (текст, колонтитулы, сноски) в архиве после заполнения. */
export function collapseDotsInZip(zip: ZipLike): void {
  for (const part of zip.file(/^word\/.+\.xml$/)) {
    const xml = part.asText();
    const next = collapseMarkedDots(xml);
    if (next !== xml) zip.file(part.name, next);
  }
}
