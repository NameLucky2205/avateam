/**
 * Реклама в ящике поддержки: признаки, по которым письмо не становится
 * обращением, даже если разбор почты (classify.ts) оставил его в «Переписке».
 *
 * Было (жучок №216, 19.10.2026): в очереди обращений — «Коммерческое
 * предложение от promo.example.com» (раз в три дня с 2026-06, с адресов kp@,
 * kp@s3.…, support@) и «the domain … is for sale» со случайного адреса.
 * Адрес у них «человеческий», заголовка List-Unsubscribe нет.
 *
 * Здесь — то, что видно только в ящике поддержки и только по самому письму:
 *   * рекламные обороты в тексте (SEO, справочник сайтов, продажа домена) —
 *     клиент линии так не пишет;
 *   * рассылка: тот же текст с того же домена уже приходил не раз, а мы этому
 *     домену ни разу не писали (repeatedMailing в support-inbox.ts).
 * Чистые функции — без базы; решение «обращение или нет» — в support-inbox.ts.
 */

/**
 * Обороты непрошеной рекламы в тексте письма. Узко: фраза целиком, а не
 * слово «сайт» или «SEO» — клиент может спрашивать про свой сайт.
 */
const AD_PHRASES: readonly RegExp[] = [
  /вывест[иь]\s+(?:ваш\s+)?сайт\s+в\s+топ/iu,
  /(?:добавить|разместить)\s+(?:ваш\s+)?сайт\s+\S+\s+в\s+(?:\S+\s+){0,6}(?:онлайн-)?справочник/iu,
  /seo-оптимизированн\S*\s+обзор/iu,
  /\bdo\s+you\s+want\s+to\s+(?:buy|acquire|purchase)\s+the\s+domain\b/i,
  // Новая волна (23.11.2026): SEO-рассылки с promo.example — продвижение и
  // «репутация» сайта; на 444 письмах ящика за 180 дней — ни одного клиента.
  /seo-продвижени/iu,
  /продвижени[еюя]\s+(?:вашего\s+)?сайта/iu,
  /репутаци\S*\s+(?:вашего\s+)?сайта/iu,
  // Разработка приложений «на заказ» с бесплатной почты и обнал.
  /\bare\s+you\s+interested\s+in\s+developing\b/i,
  /\bwe\s+are\s+an?\s+(?:mobile\s+)?app\s+development\s+company\b/i,
  /(?<![а-яё])обнал(?![а-яё])/iu,
];

/** Сколько начала письма смотреть: реклама говорит о себе сразу. */
const ADVERTISING_SCAN_CHARS = 4000;

/** Рекламное письмо по тексту: хотя бы один оборот из AD_PHRASES. */
export function isAdvertisingText(text: string | null | undefined): boolean {
  const body = (text ?? '').slice(0, ADVERTISING_SCAN_CHARS);
  return AD_PHRASES.some((re) => re.test(body));
}

/**
 * Подвал массовой рассылки: «отписаться» рядом со ссылкой или «ответьте на
 * это письмо словом …». Вопрос клиента «что сделать, чтобы отписаться от
 * уведомлений?» — не подвал: ссылки рядом нет, а предложение — вопрос.
 * Цитата чужого письма ниже ответа клиента не считается (withoutQuote).
 */
const UNSUBSCRIBE_WORDS = /отписаться|не\s+хотите\s+(?:больше\s+)?получать/giu;
/** Рядом с «отписаться» у рассыльщика — ссылка, кнопка или «ответьте словом». */
const LINK_HINT = /https?:\/\/|mailto:|\[|перейдите|по\s+ссылке|нажмите|ответьте\s+на\s+это\s+письмо/iu;
const REPLY_WITH_WORD = /ответьте\s+на\s+это\s+письмо\s+словом/iu;
/** Сколько знаков вокруг «отписаться» искать ссылку. */
const FOOTER_WINDOW = 120;
/** Ссылка отписки в HTML письма: адрес с unsubscribe / unsub / optout. */
const UNSUBSCRIBE_HREF = /href\s*=\s*["']?[^"'>\s]*(?:unsubscribe|\/unsub\/|opt-?out)/i;
/** Где начинается цитата чужого письма в тексте ответа. */
const TEXT_QUOTE_START = /^-{2,}\s*(?:original message|исходное сообщение|пересылаемое сообщение|forwarded message)|^(?:from|от):\s|^.{0,120}(?:wrote|писал\(?а?\)?):\s*$/imu;
/**
 * Где начинается цитата в HTML: blockquote, цитата Gmail, «-----Original» и
 * Outlook. Outlook цитату в blockquote не кладёт (GitLab #301): в вебе и новом
 * клиенте это блок `divRplyFwdMsg` (в пересланном чужим сервером — `x_divRplyFwdMsg`)
 * после `appendonsend`, в настольном — шапка `OutlookMessageHeader` либо блок
 * с серой чертой сверху и жирным «From:» / «От:». Ответ клиента с цитатой
 * нашего же письма со ссылкой отписки считался рассылкой.
 */
const HTML_QUOTE_START = new RegExp([
  '<blockquote',
  'class=(?:["\'][^"\']*(?:gmail_quote|moz-cite-prefix|OutlookMessageHeader)|(?:gmail_quote|moz-cite-prefix|OutlookMessageHeader)(?=[\\s>]))',
  'id=["\']?(?:x_)*(?:divRplyFwdMsg|appendonsend)',
  'border-top:\\s*solid\\s+#(?:E1E1E1|B5C4DF)',
  '<div\\b[^>]*style=["\'][^"\']*border\\s*:\\s*none\\s*;\\s*border-top\\s*:\\s*solid[^"\']*["\'][^>]*>[\\s\\S]{0,400}?(?:From|От)\\s*:',
  '<hr\\b[^>]*>(?:\\s*<(?:div|p|font|span|b|strong|br)\\b[^>]*>|\\s|&nbsp;){0,12}(?:From|От)\\s*:',
  '<(?:b|strong)\\b[^>]*>\\s*(?:<span[^>]*>\\s*)*(?:From|От)\\s*:',
  '-{2,}\\s*(?:original message|исходное сообщение)',
].join('|'), 'i');
/** Длинное письмо смотрим не дальше этого. */
const FOOTER_SCAN_CHARS = 200_000;

/** Текст ответа без цитаты чужого письма: до её начала и без строк «> …». */
function withoutQuote(text: string): string {
  const start = text.search(TEXT_QUOTE_START);
  const own = start >= 0 ? text.slice(0, start) : text;
  return own.split('\n').filter((line) => !/^\s*>/.test(line)).join('\n');
}

/** Предложение с «отписаться» заканчивается вопросом — это вопрос клиента. */
function isQuestionAt(text: string, index: number): boolean {
  const end = text.slice(index).search(/[.!?\n]/u);
  return end >= 0 && text[index + end] === '?';
}

function hasTextFooter(text: string): boolean {
  if (REPLY_WITH_WORD.test(text)) return true;
  for (const match of text.matchAll(UNSUBSCRIBE_WORDS)) {
    const at = match.index ?? 0;
    if (isQuestionAt(text, at)) continue;
    const around = text.slice(Math.max(0, at - FOOTER_WINDOW), at + match[0].length + FOOTER_WINDOW);
    if (LINK_HINT.test(around)) return true;
  }
  return false;
}

/** Есть ли в письме подвал массовой рассылки со ссылкой или способом отписки. */
export function hasMassMailFooter(text: string | null | undefined, html: string | null | undefined): boolean {
  if (hasTextFooter(withoutQuote((text ?? '').slice(0, FOOTER_SCAN_CHARS)))) return true;
  const page = (html ?? '').slice(0, FOOTER_SCAN_CHARS);
  const quote = page.search(HTML_QUOTE_START);
  return UNSUBSCRIBE_HREF.test(quote >= 0 ? page.slice(0, quote) : page);
}

/** Пересланное письмо («FW:», «Fwd:», «Пересл:») клиент прислал сам. */
export function isForwardSubject(subject: string | null | undefined): boolean {
  return /^\s*(?:fwd?|пересл)\s*:/iu.test(subject ?? '');
}

/**
 * Причина «подвал рассылки» — самая слабая из причин: подвал бывает и у письма
 * живого клиента (подпись почтового сервиса, цитата). У отправителя с историей
 * по ней одной письмо не отсекают (support-inbox.ts, notTicketReason).
 */
export const MASS_MAIL_FOOTER_REASON = 'рассылка: подвал со ссылкой отписки';

/**
 * Почему письмо — реклама или рассылка, по самому письму; null — не похоже.
 * Пересланное не проверяем: клиент мог переслать рекламу с вопросом «это вы?».
 */
export function advertisingReason(
  subject: string | null | undefined, text: string | null | undefined, html: string | null | undefined,
): string | null {
  if (isForwardSubject(subject)) return null;
  if (isAdvertisingText(text)) return 'реклама по тексту';
  if (hasMassMailFooter(text, html)) return MASS_MAIL_FOOTER_REASON;
  return null;
}

/** Сколько начала текста сравнивать у рассылки: дальше — подпись, цены, ссылки отписки. */
const FINGERPRINT_BODY_CHARS = 300;
/** Короче — «Добрый день, см. вложение»: такой текст повторяют и живые люди. */
export const FINGERPRINT_MIN_BODY = 100;
/** Столько прежних писем с тем же текстом — уже рассылка. Третье по счёту — не обращение. */
export const MAILING_MIN_REPEATS = 2;

export interface MailingFingerprint { subject: string; body: string }

/** Без цифр, пунктуации и регистра: номера в теме («[KP3/65-269]») и даты у рассылки меняются. */
function squash(text: string): string {
  return text.toLowerCase().replace(/\d+/g, '').replace(/[\s\p{P}\p{S}]+/gu, ' ').trim();
}

/**
 * Отпечаток письма для поиска повторов: тема без тегов в скобках и цифр,
 * начало текста без цифр и пунктуации.
 */
export function mailingFingerprint(subject: string | null | undefined, text: string | null | undefined): MailingFingerprint {
  return {
    subject: squash((subject ?? '').replace(/\[[^\]]*\]/g, ' ')),
    body: squash(text ?? '').slice(0, FINGERPRINT_BODY_CHARS),
  };
}

/** Ответ в переписку («Re:», «Fwd:») — не рассылка, даже если тема та же. */
export function isReplySubject(subject: string | null | undefined): boolean {
  return /^\s*(?:re|fwd?|ответ|пересл)\s*:/iu.test(subject ?? '');
}

/**
 * Тот же текст уже приходил MAILING_MIN_REPEATS раз и больше. Короткие письма
 * не считаются: «Добрый день, см. вложение» повторяют и живые люди.
 */
export function isRepeatedText(current: MailingFingerprint, earlier: readonly MailingFingerprint[]): boolean {
  if (current.body.length < FINGERPRINT_MIN_BODY) return false;
  const same = earlier.filter((e) => e.subject === current.subject && e.body === current.body).length;
  return same >= MAILING_MIN_REPEATS;
}
