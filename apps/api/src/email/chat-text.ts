/**
 * Письмо как сообщение чата (GitLab #175): новый текст отдельно от цитат и подписи.
 *
 * В ветке из пяти ответов каждое письмо несёт всю предыдущую переписку и подпись.
 * В режиме «Чат» показываем только то, что человек написал в этот раз; остальное
 * — под «показать цитату». Ничего не выбрасывается: own + hidden = всё письмо.
 *
 * Срезку цитат берём ту же, что у разбора подписи (signature-parse.ts): два
 * разных определения «где начинается цитата» разошлись бы на первом же клиенте.
 */
import { ownText } from './signature-parse.js';

export interface ChatParts {
  /** Что отправитель написал в этом письме. */
  own: string;
  /** Цитаты прошлых писем и подпись — под спойлер. */
  hidden: string;
  /** Письмо можно показать пузырём; false — открывать карточкой, как раньше. */
  chat: boolean;
}

/** С какой строки начинается подпись. \b у кириллицы в JS не работает — граница слова задана явно. */
const SIGNATURE_START: readonly RegExp[] = [
  /^--\s?$/,
  /^(с\s+уважением|с\s+наилучшими\s+пожеланиями|всего\s+доброго)(?![а-яёa-z])/i,
  /^(best|kind|warm)?\s*regards\b/i,
  /^(sincerely|thanks\s+and\s+regards|yours\s+(faithfully|sincerely))\b/i,
  /^(отправлено\s+(с|из)\s|sent\s+from\s+my\s)/i,
];

/** Категории, которые чатом не читают: за ними не человек. */
const NOT_CONVERSATION = new Set(['newsletter', 'service', 'social']);
/**
 * Сколько текста разбираем. Письмо длиннее читают карточкой: разбор идёт при
 * каждом чтении ветки и не должен зависеть от размера чужого письма.
 */
export const CHAT_TEXT_MAX = 50_000;
/** Сколько таблиц в HTML считаем вёрсткой, а не подписью (подпись Outlook — одна-две). */
const LAYOUT_TABLES = 3;

function cutSignature(text: string): string {
  const lines = text.split('\n');
  const at = lines.findIndex((line) => SIGNATURE_START.some((re) => re.test(line.trim())));
  return (at < 0 ? text : lines.slice(0, at).join('\n')).trim();
}

export function chatParts(bodyText: string | null | undefined, bodyHtml: string | null | undefined, category: string | null | undefined): ChatParts {
  const text = (bodyText ?? '').replace(/\r\n/g, '\n').trim();
  if (text.length > CHAT_TEXT_MAX) return { own: '', hidden: '', chat: false };
  const own = cutSignature(ownText(text));
  // Скрытая часть — все строки письма, которых нет в новом тексте, в исходном порядке.
  const ownLines = own.split('\n');
  let cursor = 0;
  const hiddenLines = text.split('\n').filter((line) => {
    if (cursor < ownLines.length && line.trim() === ownLines[cursor]!.trim()) { cursor += 1; return false; }
    return true;
  });
  const hidden = hiddenLines.join('\n').trim();
  const layout = (bodyHtml?.match(/<table\b/gi)?.length ?? 0) >= LAYOUT_TABLES;
  return { own, hidden, chat: own.length > 0 && !layout && !NOT_CONVERSATION.has(category ?? '') };
}
