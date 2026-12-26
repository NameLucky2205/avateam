// Фирменное оформление в тексте письма: шапка с логотипом сверху, подвал —
// под подписью. Блоки — обычная разметка (packages/shared/src/mail-brands.ts):
// человек правит их как любой текст и может удалить, например логотип.
// Смена оформления убирает прежние блоки по пометке data-mail-brand и ставит
// новые; удалённый вручную блок при смене просто не найдётся.
import {
  MAIL_BRAND_BLOCK_ATTR, mailBrandFooterHtml, mailBrandHeaderHtml, type MailBrandKey,
} from '@avateam/shared';

const FORWARD_HEADER_RE = /^-+\s*Пересылаемое сообщение\s*-+$/;
/** Строка над цитатой ответа: «Имя <адрес> писал(а):». */
const QUOTE_HEADER_RE = /писал\(а\):$/;
const QUOTE_HEADER_CLASS = 'mail-quote-header';

/**
 * Текст письма с оформлением brand (null — без оформления). origin — адрес
 * приложения: логотип в тексте стоит полным адресом, иначе очистка разметки
 * вырежет картинку, а отправка не узнает логотип.
 */
export function withMailBrand(html: string, brand: MailBrandKey | null, origin: string): string {
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html');
  const root = doc.body.firstElementChild as HTMLElement;
  for (const el of Array.from(root.querySelectorAll(`[${MAIL_BRAND_BLOCK_ATTR}]`))) el.remove();
  if (brand == null) return root.innerHTML;

  root.insertAdjacentHTML('afterbegin', mailBrandHeaderHtml(brand, origin));
  const footer = doc.createElement('div');
  footer.innerHTML = mailBrandFooterHtml(brand, origin);
  const anchor = quoteStart(root);
  root.insertBefore(footer.firstElementChild!, anchor);
  return root.innerHTML;
}

/** Служебная строка над цитатой: «… писал(а):» или «Пересылаемое сообщение». */
function isQuoteHeader(el: Element): boolean {
  if (el.classList.contains(QUOTE_HEADER_CLASS)) return true;
  // В сохранённом черновике класс срезан очисткой разметки — узнаём по тексту.
  const text = (el.textContent ?? '').trim();
  return QUOTE_HEADER_RE.test(text) || FORWARD_HEADER_RE.test(text);
}

/**
 * Где начинается цитата ответа или пересылаемое письмо: подвал ставим перед
 * ней — сразу под подписью, а не под чужим письмом. Строки «… писал(а):» и
 * «Пересылаемое сообщение» над цитатой — уже её часть: подвал встаёт выше них
 * (раньше он попадал между строкой «писал(а):» и цитатой — снимок владельца
 * 05.11.2026). null — цитаты нет.
 */
function quoteStart(root: HTMLElement): Element | null {
  const quote = Array.from(root.children).find((el) => el.tagName === 'BLOCKQUOTE') ?? null;
  let start: Element | null = quote;
  while (start?.previousElementSibling && isQuoteHeader(start.previousElementSibling)) {
    start = start.previousElementSibling;
  }
  return start;
}
