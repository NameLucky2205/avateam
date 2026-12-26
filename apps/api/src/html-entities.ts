/**
 * Разбор HTML-сущностей в тексте.
 *
 * Преобразование письма в текст декодировало пять сущностей: `&nbsp;`, `&amp;`,
 * `&lt;`, `&gt;`, `&quot;`. Всё остальное доезжало до ленты как есть, и человек
 * читал «Договор &laquo;Поставка&raquo; &mdash; на согласовании». В базе таких
 * строк оказалось 10 470: девять с половиной тысяч с именованными сущностями и
 * почти тысяча с числовыми.
 *
 * Полную таблицу HTML5 (2231 имя) держать незачем: в переписке встречается
 * десяток. Числовые разбираем правилом — их вариантов бесконечно много.
 */

const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
  nbsp: ' ', ensp: ' ', emsp: ' ', thinsp: ' ', shy: '',
  laquo: '«', raquo: '»', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’',
  bdquo: '„', sbquo: '‚', mdash: '—', ndash: '–', minus: '−',
  hellip: '…', middot: '·', bull: '•', dagger: '†', sect: '§', para: '¶',
  copy: '©', reg: '®', trade: '™', deg: '°', plusmn: '±', times: '×', divide: '÷',
  frac12: '½', frac14: '¼', frac34: '¾', sup2: '²', sup3: '³',
  euro: '€', pound: '£', yen: '¥', cent: '¢', curren: '¤',
  larr: '←', rarr: '→', uarr: '↑', darr: '↓', harr: '↔',
  ne: '≠', le: '≤', ge: '≥', infin: '∞', asymp: '≈', permil: '‰',
  zwj: '', zwnj: '', lrm: '', rlm: '',
};

/** Код символа → строка; мусорные и запрещённые коды выбрасываем. */
function fromCode(code: number): string {
  if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return '';
  // Суррогатная пара сама по себе — не символ: такие коды приходят из битой
  // разметки, и String.fromCodePoint на них падает.
  if (code >= 0xd800 && code <= 0xdfff) return '';
  try {
    return String.fromCodePoint(code);
  } catch {
    return '';
  }
}

/**
 * Заменить сущности на символы. Неизвестное имя остаётся как было: показать
 * «&foo;» честнее, чем молча съесть кусок текста.
 */
export function decodeHtmlEntities(input: string): string {
  if (!input || !input.includes('&')) return input;
  return input.replace(/&(#x?[0-9a-f]+|[a-z][a-z0-9]{1,31});/gi, (whole, body: string) => {
    const b = body.toLowerCase();
    if (b.startsWith('#x')) return fromCode(Number.parseInt(b.slice(2), 16)) || whole;
    if (b.startsWith('#')) return fromCode(Number.parseInt(b.slice(1), 10)) || whole;
    return NAMED[b] ?? whole;
  });
}

/** Есть ли в строке хоть одна разбираемая сущность — для точечного ремонта данных. */
export function hasHtmlEntities(input: string): boolean {
  return !!input && decodeHtmlEntities(input) !== input;
}
