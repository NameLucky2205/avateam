// Разбор текста договора: даты действия, тип и предмет.
//
// Работает по извлечённому тексту документа (PDF/DOCX/TXT) и намеренно
// консервативен: лучше вернуть null, чем подставить в карточку выдуманное
// значение. Каждое найденное значение сопровождается фрагментом, из которого
// оно получено, — чтобы человек мог проверить, откуда взялась дата.

/** Что удалось распознать в документе. */
export interface ContractFacts {
  number: string | null;        // № договора
  signedAt: string | null;      // дата заключения, ISO yyyy-mm-dd
  startAt: string | null;       // начало действия
  endAt: string | null;         // окончание действия
  kind: ContractKind | null;    // тип договора
  subject: string | null;       // предмет: на что заключён
  items: string[];              // номенклатура из приложения/спецификации
  evidence: Record<string, string>; // фрагмент-основание по каждому полю
}

export type ContractKind =
  | 'Лицензионный'
  | 'Поставка лицензий'
  | 'Поставка'
  | 'Услуги'
  | 'Техподдержка'
  | 'Сопровождение'
  | 'Подряд'
  | 'Агентский'
  | 'Аренда'
  | 'НИОКР';

const MONTHS: Record<string, number> = {
  январ: 1, феврал: 2, март: 3, апрел: 4, ма: 5, июн: 6,
  июл: 7, август: 8, сентябр: 9, октябр: 10, ноябр: 11, декабр: 12,
};

function iso(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1990 || y > 2100) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** Дата в любом из принятых в договорах видов: 12.05.2024, 12 мая 2024 г., 2024-05-12. */
export function parseRuDate(raw: string): string | null {
  // В договорах день часто берут в кавычки-ёлочки: «12» ноября 2018 г.
  // Их и неразрывные пробелы убираем до разбора, иначе дата не собирается.
  const s = raw.trim().toLowerCase()
    .replace(/\u00a0/g, ' ')
    .replace(/[«»"'`]/g, ' ');

  // ISO проверяем первым: иначе «2024-05-12» совпадёт с точечным видом как 24-05-12.
  const isoLike = /(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (isoLike) return iso(Number(isoLike[1]), Number(isoLike[2]), Number(isoLike[3]));

  const dotted = /(\d{1,2})[.\-/](\d{1,2})[.\-/](\d{2,4})/.exec(s);
  if (dotted) {
    const y = Number(dotted[3]);
    return iso(y < 100 ? 2000 + y : y, Number(dotted[2]), Number(dotted[1]));
  }

  const wordy = /(\d{1,2})\s+([а-яё]+)\s+(\d{4})/.exec(s);
  if (wordy) {
    const stem = wordy[2] ?? '';
    for (const [key, num] of Object.entries(MONTHS)) {
      // «мая» и «март» различаем по длине основы: ключ «ма» не должен ловить «март».
      if (stem.startsWith(key) && (key !== 'ма' || stem.startsWith('мая') || stem.startsWith('май'))) {
        return iso(Number(wordy[3]), num, Number(wordy[1]));
      }
    }
  }

  return null;
}

/** Нормализация текста документа: переносы, неразрывные пробелы, лишние отступы. */
export function normalizeText(raw: string): string {
  return raw
    .replace(/ /g, ' ')
    .replace(/-\s*\n\s*/g, '')      // перенос слова по дефису
    .replace(/\r/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Тип договора: сначала более узкие формулировки, потом общие. Порядок важен —
// «договор поставки лицензий» не должен определиться как обычная поставка.
const KIND_RULES: ReadonlyArray<{ kind: ContractKind; re: RegExp }> = [
  { kind: 'Поставка лицензий', re: /поставк[а-яё]*\s+(?:неисключительн[а-яё]*\s+)?(?:прав|лицензи)/i },
  { kind: 'Лицензионный', re: /лицензионн[а-яё]*\s+договор|сублицензионн[а-яё]*|неисключительн[а-яё]*\s+прав/i },
  { kind: 'Техподдержка', re: /техническ[а-яё]*\s+поддержк[а-яё]*|технической поддержки/i },
  { kind: 'Сопровождение', re: /сопровожден[а-яё]+/i },
  { kind: 'НИОКР', re: /научно-исследовательск[а-яё]+|опытно-конструкторск[а-яё]+/i },
  { kind: 'Подряд', re: /договор[а-яё]*\s+подряда|подрядн[а-яё]+/i },
  { kind: 'Агентский', re: /агентск[а-яё]+\s+договор/i },
  { kind: 'Аренда', re: /договор[а-яё]*\s+аренды|арендодател/i },
  { kind: 'Поставка', re: /договор[а-яё]*\s+поставки|поставщик\s+обязуется/i },
  { kind: 'Услуги', re: /оказани[а-яё]+\s+услуг|исполнитель\s+обязуется\s+оказать|возмездного оказания услуг/i },
];

function around(text: string, index: number, width = 140): string {
  const from = Math.max(0, index - width / 2);
  return text.slice(from, from + width).replace(/\n/g, ' ').trim();
}

/** Тип договора по преамбуле и предмету. */
export function detectKind(text: string): { kind: ContractKind | null; evidence: string } {
  for (const rule of KIND_RULES) {
    const m = rule.re.exec(text);
    if (m) return { kind: rule.kind, evidence: around(text, m.index) };
  }
  return { kind: null, evidence: '' };
}

/**
 * Предмет договора: абзац после «Предмет договора» либо формулировка
 * «обязуется …». Обрезаем до первого предложения — в карточке нужен смысл,
 * а не страница текста.
 */
export function detectSubject(text: string): { subject: string | null; evidence: string } {
  const heading = /предмет\s+договора\s*[.:\n]?\s*([\s\S]{40,600})/i.exec(text);
  const source = heading?.[1]
    ?? /(?:исполнитель|поставщик|лицензиар|подрядчик)\s+обязуется([\s\S]{20,400})/i.exec(text)?.[0]
    ?? null;
  if (!source) return { subject: null, evidence: '' };

  const cleaned = source.replace(/^\s*\d+(\.\d+)*\s*/, '').replace(/\n/g, ' ').trim();
  const sentence = /^(.+?[.;])(\s|$)/.exec(cleaned)?.[1] ?? cleaned;
  const subject = sentence.slice(0, 300).trim();
  return { subject: subject.length >= 20 ? subject : null, evidence: cleaned.slice(0, 200) };
}

/**
 * Номенклатура из приложения/спецификации: строки перечня с наименованием.
 * Берём строки, похожие на позиции таблицы, и отбрасываем служебные.
 */
export function detectItems(text: string): string[] {
  const appendix = /(?:приложени[а-яё]*|спецификаци[а-яё]*)[\s\S]{0,4000}/i.exec(text)?.[0];
  if (!appendix) return [];
  const skip = /^(итого|всего|ндс|сумма|цена|кол-во|количество|№|n\s|наименование|стоимость|подпис|заказчик|исполнитель|поставщик)/i;
  const items: string[] = [];
  for (const line of appendix.split('\n')) {
    const t = line.replace(/^\s*\d+[.)]?\s*/, '').trim();
    if (t.length < 8 || t.length > 200) continue;
    if (skip.test(t)) continue;
    if (!/[а-яёa-z]{4}/i.test(t)) continue;   // строка без слов — это про цифры таблицы
    items.push(t);
    if (items.length >= 20) break;
  }
  return items;
}

/** Текст того же предложения перед позицией: до точки, точки с запятой или переноса. */
function clauseBefore(text: string, index: number, width = 80): string {
  const head = text.slice(Math.max(0, index - width), index);
  return head.slice(Math.max(head.lastIndexOf('.'), head.lastIndexOf(';'), head.lastIndexOf('\n')) + 1);
}

/*
 * Дата нормативного акта — не дата договора.
 *
 * Было (жучок №153): у договоров КЭП «Начало» стало 06.04.2011, а «Окончание»
 * 06.04.2016 — первой датой «… года» в тексте оказалась ссылка «Федеральным
 * законом от 6 апреля 2011 года № 63-ФЗ», а «в течение 5 лет» из пункта о
 * хранении документов дало окончание. Дата нормативного акта — та, что идёт
 * сразу за «законом от», «постановлением Правительства РФ от», «приказом
 * … от», либо за которой стоит номер «№ 63-ФЗ»; такая договорной не считается.
 * Упоминание закона где-то раньше в предложении дату не отбрасывает: «в
 * соответствии с Гражданским кодексом, действует до 31.12.2025» — дата договора.
 */
const LEGAL_ACT_BEFORE = /(?:закон|кодекс|постановлени|приказ|распоряжени)[^.;\n,]{0,40}\sот\s*«?\s*$/i;
const LEGAL_ACT_AFTER = /^\s*(?:г\.?|года)?\s*№\s*\d+[\dА-ЯA-Z/-]*-(?:ФЗ|ФКЗ)/i;

function isLegalActDate(text: string, index: number, length: number): boolean {
  return LEGAL_ACT_BEFORE.test(clauseBefore(text, index)) || LEGAL_ACT_AFTER.test(text.slice(index + length, index + length + 30));
}

/** Даты: заключения, начала и окончания действия. */
export function detectDates(text: string): {
  signedAt: string | null; startAt: string | null; endAt: string | null;
  evidence: Record<string, string>;
} {
  const evidence: Record<string, string> = {};

  // Разбираем ВСЁ совпадение: у словесной даты значимые части лежат в разных
  // группах, и по одной первой («12») дата не собирается. Берём первое
  // совпадение, которое не ссылка на закон.
  const pick = (re: RegExp, key: string): string | null => {
    for (const m of text.matchAll(new RegExp(re.source, `${re.flags}g`))) {
      // Проверяем место самой даты, а не ключевого слова («действует до …»).
      const at = m[1] ? m.index + Math.max(0, m[0].indexOf(m[1])) : m.index;
      if (isLegalActDate(text, at, m[0].length - (at - m.index))) continue;
      const date = parseRuDate(m[0]) ?? parseRuDate(m[1] ?? '');
      if (!date) continue;
      evidence[key] = around(text, m.index);
      return date;
    }
    return null;
  };

  const signedAt =
    pick(/«?\s*(\d{1,2})\s*»?\s*([а-яё]+)\s+(\d{4})\s*(?:г|года)/i, 'signedAt') ??
    pick(/от\s+«?\s*(\d{1,2}[.\-/]\d{1,2}[.\-/]\d{2,4})/i, 'signedAt');

  const endAt =
    pick(/действу[а-яё]+\s+(?:до|по)\s+«?\s*([^\n;]{6,40})/i, 'endAt') ??
    pick(/срок\s+действия[^.\n]{0,60}?(?:до|по)\s+([^\n;]{6,40})/i, 'endAt');

  const startAt =
    pick(/вступа[а-яё]+\s+в\s+силу\s+(?:с|со)\s+«?\s*([^\n;]{6,40})/i, 'startAt') ??
    pick(/действу[а-яё]+\s+с\s+«?\s*([^\n;]{6,40})/i, 'startAt');

  return { signedAt, startAt, endAt, evidence };
}

/** Длительность в этом предложении относится не к договору: хранение, гарантия, подпись. */
const NOT_CONTRACT_TERM = /(?:хран|архив|гаранти|конфиденциальн|сертификат|ключ|давност|претензи)/i;

// Числительные словами: в договорах срок дублируют прописью — «на срок 1 (один) год».
const WORD_NUMBERS: Record<string, number> = {
  один: 1, одного: 1, два: 2, двух: 2, три: 3, трёх: 3, трех: 3, четыре: 4, четырёх: 4, четырех: 4,
  пять: 5, пяти: 5, шесть: 6, шести: 6, семь: 7, семи: 7, восемь: 8, восьми: 8,
  девять: 9, девяти: 9, десять: 10, десяти: 10, двенадцать: 12, двенадцати: 12,
};

/**
 * Срок действия, заданный длительностью: «на срок 1 (один) год», «в течение 12
 * месяцев». Возвращает число месяцев — по нему считаем дату окончания от даты
 * заключения. Бессрочные и привязанные к сроку сертификата не считаем: там даты
 * действительно нет, и придумывать её нельзя.
 */
export function detectTermMonths(text: string): number | null {
  const re = /(?:на\s+срок|сроком\s+на|в\s+течение)\s+(\d{1,3})?\s*(?:\(\s*([а-яё]+)\s*\))?\s*(год|года|лет|месяц\w*)/gi;
  for (const m of text.matchAll(re)) {
    // «Хранить в течение 5 лет», «гарантия на срок 1 год», «срок действия
    // сертификата» — длительность чего-то другого, а не договора (жучок №153).
    if (NOT_CONTRACT_TERM.test(clauseBefore(text, m.index))) continue;
    const digits = m[1] ? Number(m[1]) : null;
    const word = m[2] ? WORD_NUMBERS[m[2].toLowerCase()] ?? null : null;
    const n = digits ?? word;
    if (!n || n <= 0 || n > 120) continue;
    return /месяц/i.test(m[3] ?? '') ? n : n * 12;
  }
  return null;
}

/** Номер договора из шапки документа. */
export function detectNumber(text: string): string | null {
  const m = /договор[а-яё]*[^\n№]{0,40}№\s*([^\s,;]{1,30})/i.exec(text)
    ?? /№\s*([\wА-Яа-я][\wА-Яа-я\-/]{0,29})/.exec(text);
  const raw = m?.[1]?.replace(/[.,;]+$/, '') ?? null;
  return raw && raw.length <= 30 ? raw : null;
}

/** Полный разбор документа договора. */
export function parseContract(rawText: string): ContractFacts {
  const text = normalizeText(rawText);
  const { kind, evidence: kindEv } = detectKind(text);
  const { subject, evidence: subjEv } = detectSubject(text);
  const dates = detectDates(text);

  const evidence: Record<string, string> = { ...dates.evidence };
  if (kindEv) evidence.kind = kindEv;
  if (subjEv) evidence.subject = subjEv;

  // Даты окончания в тексте может не быть, но встречается срок длительностью —
  // тогда считаем окончание от даты начала.
  const startAt = dates.startAt ?? dates.signedAt;
  let endAt = dates.endAt;
  if (!endAt && startAt) {
    const months = detectTermMonths(text);
    if (months) {
      const d = new Date(`${startAt}T00:00:00Z`);
      d.setUTCMonth(d.getUTCMonth() + months);
      endAt = d.toISOString().slice(0, 10);
      evidence.endAt = `срок ${months} мес. от ${startAt}`;
    }
  }

  return {
    number: detectNumber(text),
    signedAt: dates.signedAt,
    startAt,
    endAt,
    kind,
    subject,
    items: detectItems(text),
    evidence,
  };
}
