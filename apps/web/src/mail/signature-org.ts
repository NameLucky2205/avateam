// Название организации из подписи письма — для поиска контрагента.
//
// Владелец 09.12.2026: «в подписи написано: Зав. отделом ГБУ РФ ЦГБ №2 — и
// автоматом должен искать по названию». Подпись — в последних строках
// письма, до цитаты чужого письма. Организацию узнаём по форме собственности
// (ГБУ, ООО, АО, ИП…): после неё идёт имя — в кавычках или без. Регион перед
// именем («РФ», «РТ») и кавычки отбрасываем: в справочнике контрагентов те же
// имена записаны то с «ёлочками», то с "лапками", а поиск ищет подстроку.

/** Формы собственности — от длинных к коротким, чтобы «ГБУЗ» не прочиталось как «ГБУ». */
const FORMS = [
  // i18n-ignore: Russian legal entity abbreviations for signature regex matching
  'ФГБУЗ', 'ФГБОУ', 'ФГБУ', 'ФГУП', 'ГБУЗ', 'ГБОУ', 'ГАУЗ', 'ГБУ', 'ГАУ', 'ГКУ', 'ГУП',
  // i18n-ignore: Russian legal entity abbreviations for signature regex matching
  'МБУЗ', 'МБОУ', 'МАОУ', 'МБУ', 'МАУ', 'МКУ', 'МУП', 'ООО', 'ОАО', 'ЗАО', 'ПАО', 'НКО', 'АНО', 'АО', 'ИП',
];
const FORM_RE = new RegExp(`(?:^|[\\s,(])(${FORMS.join('|')})(?=[\\s«"“„(]|$)(.*)$`);
/** Регион перед именем: РС(Я), РС (Я), РФ, РБ, РТ. */
const REGION_RE = /^\s*(?:РС\s*\(\s*Я\s*\)|РФ|РБ|РТ)\s*/i;
const QUOTED_RE = /[«"“„]([^«»"“”„]{2,80})[»"”“]/;
/** Где начинается цитата чужого письма — подпись ищем до неё. */
const QUOTE_START_RE = /^\s*>|(?:писал|написал|wrote)\s*(?:\(а\))?\s*:\s*$|^-{2,}\s*(?:original|исходное|пересылаемое)|^(?:from|от):\s/i;
const TAIL_LINES = 6;
const MAX_WORDS = 5;

function ownText(body: string): string[] {
  const lines = body.split(/\r?\n/);
  const end = lines.findIndex((l) => QUOTE_START_RE.test(l));
  return (end === -1 ? lines : lines.slice(0, end)).map((l) => l.trim()).filter(Boolean);
}

function clean(text: string): string {
  return text.replace(/[«»"“”„]/g, '').replace(/\s+/g, ' ').trim();
}

/** Имя после формы собственности: из кавычек, иначе до запятой — не длиннее MAX_WORDS слов. */
function nameAfterForm(rest: string): string {
  const afterRegion = rest.replace(REGION_RE, '');
  const quoted = QUOTED_RE.exec(afterRegion);
  if (quoted && afterRegion.trimStart().startsWith(quoted[0])) return clean(quoted[1]!);
  const head = afterRegion.split(/[,;]/)[0] ?? '';
  return clean(head).split(' ').slice(0, MAX_WORDS).join(' ').replace(/[.:]+$/, '');
}

/**
 * Что искать среди контрагентов — от самого точного к широкому: имя
 * («ЦГБ №2»), его первое слово («ЦГБ»), строка целиком с формой
 * («ГБУ РФ ЦГБ №2»). Пусто — в подписи организации не нашлось.
 */
export function orgQueriesFromSignature(body: string): string[] {
  const tail = ownText(body ?? '').slice(-TAIL_LINES).reverse();
  for (const line of tail) {
    const m = FORM_RE.exec(line);
    const name = m ? nameAfterForm(m[2] ?? '') : clean(QUOTED_RE.exec(line)?.[1] ?? '');
    if (name.length < 2) continue;
    const first = name.split(' ')[0] ?? '';
    const full = m ? clean(`${m[1]} ${(m[2] ?? '').split(/[,;]/)[0]}`) : '';
    return [...new Set([name, first.length >= 3 && first !== name ? first : '', full !== name ? full : ''])]
      .filter((q) => q.length >= 2);
  }
  return [];
}
