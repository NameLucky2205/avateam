// Разбор подписи письма: телефон и организация отправителя.
//
// Главное правило — читать ТОЛЬКО собственный текст отправителя. В ответе почти
// всегда лежит процитированное исходное письмо с ЧУЖОЙ подписью: взяв телефон
// оттуда, мы записали бы в карточку клиента номер собственного сотрудника.
// Такую ошибку потом не найти — она выглядит как правдоподобные данные.

/** Разделители цитаты: всё, что после них, написано не отправителем. */
const QUOTE_MARKERS: readonly RegExp[] = [
  /^-{2,}\s*Original Message\s*-{2,}/im,
  /^-{2,}\s*Пересылаемое сообщение\s*-{2,}/im,
  /^_{5,}$/m,
  // Отступ — только пробелы и табы в пределах строки. «^\s*» с флагом m шёл через
  // все пустые строки подряд от каждого начала строки: на письме с тысячами
  // пустых строк разбор занимал секунды и держал весь сервер (ревью 23.11.2026).
  /^[ \t]*From:[ \t].+$/im,
  /^[ \t]*От(?:[ \t]+кого)?:[ \t].+$/im,
  /^[ \t]*\d{1,2}[ \t]+\S+[ \t]+\d{4}[ \t]+г\.,[ \t].+[ \t]написал/im,
  /^[ \t]*On[ \t].+[ \t]wrote:$/im,
];

/** Оставить только собственный текст отправителя (до первой цитаты). */
export function ownText(raw: string | null | undefined): string {
  const text = (raw ?? '').replace(/\r\n/g, '\n');
  if (!text) return '';

  let cut = text.length;
  for (const marker of QUOTE_MARKERS) {
    const m = marker.exec(text);
    if (m && m.index < cut) cut = m.index;
  }

  // Строки-цитаты «> …» отбрасываем отдельно: они встречаются и до разделителя.
  return text.slice(0, cut)
    .split('\n')
    .filter((line) => !/^\s*>/.test(line))
    .join('\n')
    .trim();
}

/**
 * Телефон в российском формате, приведённый к +7XXXXXXXXXX.
 * Номера короче 11 цифр и всякие «ИНН 7701234567» не берём: у ИНН тоже 10 цифр,
 * поэтому требуем телефонную разметку — скобки, дефисы, плюс или слово «тел».
 */
export function extractPhone(text: string): string | null {
  // Два случая: номер с подписью «тел.:» и голый номер в телефонной разметке.
  // Ограничители по краям обязательны — иначе одиннадцать цифр находятся внутри
  // номера счёта, и в карточку попадает «телефон», которого не существует.
  const labelled = /(?:тел|телефон|моб|сот|phone|mob|cell)[а-яё.]*\s*:?\s*(\+?[\d\s()-]{11,25})/gi;
  const bare = /(?<![\d])(?:\+7|8)[\s(-]?\d{3}[\s)-]?\d{3}[\s-]?\d{2}[\s-]?\d{2}(?![\d])/g;

  for (const re of [labelled, bare]) {
    for (const m of text.matchAll(re)) {
      const digits = (m[1] ?? m[0]).replace(/\D/g, '');
      if (digits.length !== 11) continue;
      if (!/^[78]/.test(digits)) continue;
      return `+7${digits.slice(1)}`;
    }
  }
  return null;
}

/** Организация из подписи: ООО «Ромашка», АО "Вектор", ИП Иванов. */
export function extractOrganization(text: string): string | null {
  // Границу слова задаём явно: в JS «\b» опирается на латиницу и между пробелом
  // и «О» границы не видит, поэтому кириллические формы так не находятся.
  const re = /(?:^|[^А-Яа-яЁёA-Za-z])(ООО|АО|ЗАО|ПАО|ОАО|ИП|НКО|АНО)\s*[«"']?([^\n«»"']{2,80})[»"']?/;
  const m = re.exec(text);
  if (!m) return null;

  const form = m[1] ?? '';
  const name = (m[2] ?? '').trim().replace(/[,.;]+$/, '');
  if (!name) return null;

  // Хвост строки после запятой или двойного пробела — это уже должность или
  // адрес, а не название.
  const clean = name.split(/\s{2,}|,/)[0]?.trim() ?? name;
  return clean ? `${form} ${clean}`.trim() : null;
}

export interface SignatureFacts {
  phone: string | null;
  organization: string | null;
}

/** Факты из подписи письма. Цитата исходного письма не учитывается. */
export function parseSignature(bodyText: string | null | undefined): SignatureFacts {
  const own = ownText(bodyText);
  if (!own) return { phone: null, organization: null };
  return { phone: extractPhone(own), organization: extractOrganization(own) };
}
