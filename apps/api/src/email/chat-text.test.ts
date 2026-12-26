import { describe, expect, it } from 'vitest';
import { chatParts } from './chat-text.js';

describe('письмо как сообщение чата: новый текст отдельно от цитат и подписи', () => {
  it('русский клиент: «… написал:» и цитата уходят под спойлер', () => {
    const text = 'Добрый день!\nСчёт получили, оплатим в пятницу.\n\n12 ноября 2026 г., 10:15 Иван Петров <ivan@x.ru> написал:\n> Высылаю счёт\n> во вложении';
    const parts = chatParts(text, null, 'personal');
    expect(parts.own).toBe('Добрый день!\nСчёт получили, оплатим в пятницу.');
    expect(parts.hidden).toContain('написал:');
    expect(parts.hidden).toContain('> Высылаю счёт');
    expect(parts.chat).toBe(true);
  });

  it('английский клиент: «On … wrote:»', () => {
    const parts = chatParts('Thanks, got it.\n\nOn Mon, Nov 9, 2026 at 10:15 AM Ivan <ivan@x.ru> wrote:\n> the invoice', null, null);
    expect(parts.own).toBe('Thanks, got it.');
    expect(parts.hidden).toMatch(/^On Mon/);
  });

  it('подпись после «--» и после «С уважением» сворачивается', () => {
    expect(chatParts('Договор подписан.\n\n-- \nИван Петров\n+7 900 000-00-00', null, null))
      .toMatchObject({ own: 'Договор подписан.', hidden: '-- \nИван Петров\n+7 900 000-00-00' });
    expect(chatParts('Договор подписан.\n\nС уважением,\nИван Петров\nООО «Ромашка»', null, null).own).toBe('Договор подписан.');
    expect(chatParts('Done.\n\nBest regards,\nIvan', null, null).own).toBe('Done.');
    expect(chatParts('Ок\n\nОтправлено с iPhone', null, null).own).toBe('Ок');
  });

  it('письмо из одной подписи или одной цитаты пузырём не показывается', () => {
    expect(chatParts('С уважением,\nИван', null, null)).toMatchObject({ own: '', chat: false });
    expect(chatParts('> только цитата', null, null).chat).toBe(false);
    expect(chatParts('', null, null)).toEqual({ own: '', hidden: '', chat: false });
  });

  it('ничего не теряется: новый текст и скрытая часть вместе дают всё письмо', () => {
    const text = 'Строка 1\n> цитата внутри\nСтрока 2\n\nС уважением,\nИван\n\nOn Mon wrote:\n> хвост';
    const parts = chatParts(text, null, null);
    expect(parts.own).toBe('Строка 1\nСтрока 2');
    for (const piece of ['> цитата внутри', 'С уважением,', 'Иван', 'On Mon wrote:', '> хвост']) expect(parts.hidden).toContain(piece);
  });

  it('рассылка и письмо с вёрсткой открываются карточкой, как раньше', () => {
    expect(chatParts('Скидки недели', '<p>Скидки</p>', 'newsletter').chat).toBe(false);
    expect(chatParts('Уведомление', null, 'service').chat).toBe(false);
    const layout = '<table><tr><td><table><tr><td><table><tr><td>Новости</td></tr></table></td></tr></table></td></tr></table>';
    expect(chatParts('Новости компании', layout, 'personal').chat).toBe(false);
    expect(chatParts('Обычный ответ', '<div>Обычный ответ</div><table><tr><td>подпись</td></tr></table>', 'personal').chat).toBe(true);
  });

  it('письмо с тысячами пустых строк разбирается мгновенно, а не держит сервер', () => {
    const started = Date.now();
    const parts = chatParts('привет\n' + ' \n'.repeat(20000) + 'x', null, null);
    expect(Date.now() - started).toBeLessThan(500);
    expect(parts.own.startsWith('привет')).toBe(true);
  });

  it('очень длинное письмо чатом не разбирается — открывается карточкой', () => {
    expect(chatParts('строка\n'.repeat(10000), null, null)).toEqual({ own: '', hidden: '', chat: false });
  });

  it('обычные слова в начале письма подписью не считаются', () => {
    expect(chatParts('Спасибо за внимание к нашей компании!\nНужен счёт на 10 мест.', null, null).own).toContain('Нужен счёт');
    expect(chatParts('Нужен счёт.\n\n___\nАдрес доставки: Якутск', null, null).own).toContain('Адрес доставки');
  });
});
