import { describe, expect, it } from 'vitest';
import {
  FINGERPRINT_MIN_BODY, advertisingReason, hasMassMailFooter, isAdvertisingText, isForwardSubject, isRepeatedText,
  isReplySubject, mailingFingerprint,
} from './advertising.js';

/**
 * Реклама в ящике поддержки (жучок №216). Тексты — по письмам, ставшим
 * обращениями 15.10.2026 и 18.10.2026, с обезличенными сайтами и адресами.
 */
const SPRAVKA = 'Предлагаю добавить сайт clinic-example.ru в самый большой городской онлайн-справочник компаний и '
  + 'организаций России. У нас зарегистрировано более 1 миллиона сайтов. Добавление в онлайн-справочник — 2500 руб. '
  + 'А вместе с этим поможем вывести ваш сайт в ТОП-10 Яндекс и Google в течение 3-х месяцев. Пишем уникальные '
  + 'SEO-оптимизированные обзоры с ключевыми словами.';
const DOMAIN_SALE = 'Hello do you want to acquire the domain name shop24.com? John';

describe('isAdvertisingText — реклама по тексту письма', () => {
  it('справочник сайтов и «вывести в ТОП» — реклама', () => {
    expect(isAdvertisingText(SPRAVKA)).toBe(true);
    expect(isAdvertisingText('Поможем вывести сайт в топ выдачи за месяц')).toBe(true);
  });

  it('продажа домена — реклама', () => {
    expect(isAdvertisingText(DOMAIN_SALE)).toBe(true);
  });

  it('клиент про свой сайт, SEO или справочник — не реклама', () => {
    expect(isAdvertisingText('Добрый день! Не открывается наш сайт crb.example, пишет ошибку 502.')).toBe(false);
    expect(isAdvertisingText('Подскажите, как добавить новый кабинет в справочник подразделений РМИС?')).toBe(false);
    expect(isAdvertisingText('Нужен SEO-аудит? Нет, нам нужна помощь с выгрузкой в ЕГИСЗ.')).toBe(false);
    expect(isAdvertisingText('')).toBe(false);
    expect(isAdvertisingText(null)).toBe(false);
  });
});

describe('mailingFingerprint и isRepeatedText — рассылка одного текста', () => {
  const print = (subject: string, body: string) => mailingFingerprint(subject, body);

  it('номера в теме и цифры в тексте не делают письма разными', () => {
    const a = print('[KP3/62-269] Коммерческое предложение от site.example', `${SPRAVKA} Цена 2500 руб.`);
    const b = print('[KP/65-269] Коммерческое предложение от site.example', `${SPRAVKA} Цена 4900 руб.`);
    expect(a).toEqual(b);
  });

  it('третье одинаковое письмо — рассылка, второе — ещё нет', () => {
    const p = print('Коммерческое предложение', SPRAVKA);
    expect(isRepeatedText(p, [p])).toBe(false);
    expect(isRepeatedText(p, [p, p])).toBe(true);
  });

  it('другая тема или другой текст — не повтор', () => {
    const p = print('Коммерческое предложение', SPRAVKA);
    expect(isRepeatedText(p, [print('Другая тема', SPRAVKA), print('Другая тема', SPRAVKA)])).toBe(false);
    expect(isRepeatedText(p, [print('Коммерческое предложение', `Иной текст. ${SPRAVKA}`),
      print('Коммерческое предложение', `Иной текст. ${SPRAVKA}`)])).toBe(false);
  });

  it('короткое письмо повтором не считается: «см. вложение» шлют и живые люди', () => {
    const short = print('Счёт', 'Добрый день, см. вложение.');
    expect(short.body.length).toBeLessThan(FINGERPRINT_MIN_BODY);
    expect(isRepeatedText(short, [short, short, short])).toBe(false);
  });

  it('ответ в переписку узнаётся по теме', () => {
    expect(isReplySubject('Re: настройка')).toBe(true);
    expect(isReplySubject('FWD: счёт')).toBe(true);
    expect(isReplySubject('Ответ: заявка')).toBe(true);
    expect(isReplySubject('Коммерческое предложение')).toBe(false);
  });
});

/**
 * Новая волна рекламы (23.11.2026): рекламная рассылка сменила домен на promo.example,
 * пишет с нового поддомена и с новым текстом каждый раз. Тексты — по письмам из
 * очереди обращений, сайт обезличен. На 444 письмах ящика поддержки за 180 дней
 * эти признаки не задели ни одного письма клиента.
 */
const PROMO_AD = {
  seo: 'Здравствуйте!Я отправлял вам недавно коммерческое предложение по продвижению вашего сайта clinic-example.ru. '
    + 'Вы просили напомнить, чтобы вернуться к рассмотрению.',
  package: 'Здравствуйте!Для SEO-продвижения clinic-example.ru есть готовое решение — пакет «ВСЁ ВКЛЮЧЕНО!».',
  reputation: 'Здравствуйте!Дайте, пожалуйста, обратную связь. Репутация сайта в поиске — это то, что либо помогает продавать.',
  footer: 'Менеджер по работе с партнерами Онлайн-справочник https://promo.example/addsite[Отписаться от коммерческого предложения]',
};

describe('isAdvertisingText — новые обороты рекламы', () => {
  it('продвижение и репутация сайта — реклама', () => {
    expect(isAdvertisingText(PROMO_AD.seo)).toBe(true);
    expect(isAdvertisingText(PROMO_AD.package)).toBe(true);
    expect(isAdvertisingText(PROMO_AD.reputation)).toBe(true);
  });

  it('разработка приложений «на заказ» и обнал — реклама', () => {
    expect(isAdvertisingText("Hello, I hope you're doing well! Are you interested in developing a mobile app?")).toBe(true);
    expect(isAdvertisingText('Hello, We are a Mobile app development company. Would you be interested?')).toBe(true);
    expect(isAdvertisingText('Здравствуйте! Нужен обнал безналичных средств или обмен криптовалюты?')).toBe(true);
  });

  it('вопросы клиента рядом с этими словами — не реклама', () => {
    expect(isAdvertisingText('Мы продвигаем внедрение РМИС, подскажите по продвижению заявки в ЕГИСЗ.')).toBe(false);
    expect(isAdvertisingText('У нас не работает мобильное приложение, are you able to help?')).toBe(false);
    expect(isAdvertisingText('Не проходит обналичивание чека в кассовом модуле.')).toBe(false);
  });
});

describe('hasMassMailFooter — подвал массовой рассылки со ссылкой отписки', () => {
  it('отписка в тексте — как пишут рассыльщики', () => {
    expect(hasMassMailFooter(PROMO_AD.footer, null)).toBe(true);
    expect(hasMassMailFooter('Чтобы отписаться от этой рассылки, перейдите по ссылке', null)).toBe(true);
    expect(hasMassMailFooter('Если Вы хотите отписаться от всех наших писем, перейдите на страницу настроек', null)).toBe(true);
    expect(hasMassMailFooter('Если вы больше не хотите получать рассылку: Отписаться [https://srm.example/api/unsubscribe]', null)).toBe(true);
    expect(hasMassMailFooter('editor@b2.example Отписаться от рассылки <mailto:unsubscribe@econ.example>', null)).toBe(true);
    expect(hasMassMailFooter('Отписаться: ответьте на это письмо словом «стоп»', null)).toBe(true);
    expect(hasMassMailFooter('Если не хотите получать наши предложения, ответьте на это письмо словом «Отписаться».', null)).toBe(true);
  });

  it('ссылка отписки в HTML', () => {
    expect(hasMassMailFooter('', '<a href="https://ats.example.ru/unsub/MWEx">Отписаться от рассылки</a>')).toBe(true);
    expect(hasMassMailFooter('', "<a href='https://site.example/emailtracker.php?do=unsubscribe&amp;d=1'>x</a>")).toBe(true);
    expect(hasMassMailFooter('', '<a href="mailto:unsubscribe@econ.example?subject=stop">Отписаться</a>')).toBe(true);
  });

  it('клиент спрашивает, как отписаться, — это не подвал рассылки', () => {
    expect(hasMassMailFooter('Подскажите, как отписаться от уведомлений AVATEAM на почту?', null)).toBe(false);
    expect(hasMassMailFooter('Что нужно сделать, чтобы отписаться от уведомлений AVATEAM?', null)).toBe(false);
    expect(hasMassMailFooter('Если вы хотите отписаться от этой рассылки, перейдите по ссылке? Она не работает', null))
      .toBe(false);
    expect(hasMassMailFooter('Хочу отписаться от рассылки, но кнопки нет', '<p>Хочу отписаться</p>')).toBe(false);
    expect(hasMassMailFooter(null, null)).toBe(false);
  });

  it('подвал в цитате чужого письма ниже ответа клиента — не признак', () => {
    const reply = 'Добрый день! Пришло вот такое письмо, это от вас?\n\n-----Original Message-----\n'
      + 'From: news@shop.example\nЧтобы отписаться от этой рассылки, перейдите по ссылке https://shop.example/u';
    expect(hasMassMailFooter(reply, null)).toBe(false);
    expect(hasMassMailFooter('Это от вас?\n> Чтобы отписаться от этой рассылки, перейдите по ссылке https://x.example', null))
      .toBe(false);
    expect(hasMassMailFooter('Это от вас?', '<p>Это от вас?</p><blockquote><a href="https://x.example/unsubscribe">Отписаться</a></blockquote>'))
      .toBe(false);
  });

  // GitLab #301: Outlook не кладёт цитату в blockquote. Адреса выдуманы.
  const QUOTED_FOOTER = '<p>Вы получили это письмо, потому что подписаны.</p>'
    + '<a href="https://news.vendor.example/unsubscribe/k7">Отписаться</a>';

  it('ответ из Outlook (веб, EN): цитата в divRplyFwdMsg со ссылкой отписки — не рассылка', () => {
    const html = '<div class="elementToProof">Hello, the invoice is still wrong, please check.</div>'
      + '<div id="appendonsend"></div><hr style="display:inline-block;width:98%" tabindex="-1">'
      + '<div id="divRplyFwdMsg" dir="ltr"><font face="Calibri, sans-serif" style="font-size:11pt" color="#000000">'
      + '<b>From:</b> Support &lt;help@vendor.example&gt;<br><b>Sent:</b> Monday, November 23, 2026 10:15<br>'
      + '<b>To:</b> Client &lt;buh@clinic.example&gt;<br><b>Subject:</b> Invoice</font><div>&nbsp;</div></div>'
      + `<div>${QUOTED_FOOTER}</div>`;
    expect(hasMassMailFooter('Hello, the invoice is still wrong, please check.', html)).toBe(false);
  });

  it('ответ из Outlook (веб, RU), пересланный чужим сервером с приставкой x_ — не рассылка', () => {
    const html = '<div>Добрый день! Счёт всё ещё неверный, проверьте.</div>'
      + '<hr tabindex="-1" style="display:inline-block; width:98%">'
      + '<div id="x_divRplyFwdMsg" dir="ltr"><font face="Calibri, sans-serif" color="#000000" style="font-size:11pt">'
      + '<b>От:</b> Поддержка &lt;help@vendor.example&gt;<br><b>Отправлено:</b> 23 ноября 2026 г. 10:15<br>'
      + '<b>Кому:</b> Бухгалтерия &lt;buh@clinic.example&gt;<br><b>Тема:</b> Счёт</font></div>'
      + `<div>${QUOTED_FOOTER}</div>`;
    expect(hasMassMailFooter('Добрый день! Счёт всё ещё неверный, проверьте.', html)).toBe(false);
  });

  it('ответ из настольного Outlook: шапка цитаты с чертой и жирным «From:» / «От:» — не рассылка', () => {
    const header = (from: string): string => '<div class=WordSection1><p class=MsoNormal>Проверьте счёт, пожалуйста.</p>'
      + "<div style='border:none;border-top:solid #E1E1E1 1.0pt;padding:3.0pt 0cm 0cm 0cm'>"
      + `<p class=MsoNormal><b>${from}</b> Support &lt;help@vendor.example&gt;</p></div>${QUOTED_FOOTER}</div>`;
    expect(hasMassMailFooter('Проверьте счёт, пожалуйста.', header('From:'))).toBe(false);
    expect(hasMassMailFooter('Проверьте счёт, пожалуйста.', header('От:'))).toBe(false);
    const plain = `<p>Проверьте счёт.</p><p><b><span lang=EN-US>From:</span></b> help@vendor.example</p>${QUOTED_FOOTER}`;
    expect(hasMassMailFooter('Проверьте счёт.', plain)).toBe(false);
    const classic = `<p>Проверьте счёт.</p><div class="OutlookMessageHeader">help@vendor.example</div>${QUOTED_FOOTER}`;
    expect(hasMassMailFooter('Проверьте счёт.', classic)).toBe(false);
    // Произвольный цвет рамки в border:none;border-top:solid + обычный текст From:/От: без <b>.
    const customBorderEn = '<p>Please re-check the invoice.</p>'
      + '<div style="border:none;border-top:solid #CCCCCC 1.0pt;padding:3pt 0 0 0">'
      + `<p>From: Support &lt;help@vendor.example&gt;</p></div>${QUOTED_FOOTER}`;
    const customBorderRu = '<p>Проверьте, пожалуйста, счёт.</p>'
      + '<div style="border:none;border-top:solid #CCCCCC 1.0pt;padding:3pt 0 0 0">'
      + `<p>От: Поддержка &lt;help@vendor.example&gt;</p></div>${QUOTED_FOOTER}`;
    expect(hasMassMailFooter('Please re-check the invoice.', customBorderEn)).toBe(false);
    expect(hasMassMailFooter('Проверьте, пожалуйста, счёт.', customBorderRu)).toBe(false);
    // Разделитель <hr> с последующим From:/От: (EN и RU, в том числе через <strong>).
    const hrEn = `<p>Please check.</p><hr style="width:98%"><div><strong>From:</strong> help@vendor.example</div>${QUOTED_FOOTER}`;
    const hrRu = `<p>Проверьте, пожалуйста.</p><hr><p>От: Поддержка &lt;help@vendor.example&gt;</p>${QUOTED_FOOTER}`;
    expect(hasMassMailFooter('Please check.', hrEn)).toBe(false);
    expect(hasMassMailFooter('Проверьте, пожалуйста.', hrRu)).toBe(false);
  });

  it('ответ из Gmail (контроль): цитата в gmail_quote со ссылкой отписки — не рассылка', () => {
    const html = '<div dir="ltr">Добрый день! Подскажите по заявке.</div>'
      + '<div class="gmail_quote"><div class="gmail_attr">Пн, 23 нояб. 2026 г., help@vendor.example:</div>'
      + `<div>${QUOTED_FOOTER}</div></div>`;
    expect(hasMassMailFooter('Добрый день! Подскажите по заявке.', html)).toBe(false);
  });

  it('явная рассылка без цитаты по-прежнему рассылка, даже свёрстанная в Outlook или с <hr>', () => {
    expect(hasMassMailFooter('', `<div class=WordSection1><p class=MsoNormal>Новинки ноября</p>${QUOTED_FOOTER}</div>`)).toBe(true);
    // <hr> без заголовка From:/От: — обычный разделитель в рассылке, не граница цитаты.
    expect(hasMassMailFooter('', `<p>Новинки ноября</p><hr><p>Подвал рассылки</p>${QUOTED_FOOTER}`)).toBe(true);
    // Ссылка отписки выше цитаты — подвал самого письма, а не чужого.
    expect(hasMassMailFooter('', `${QUOTED_FOOTER}<div id="divRplyFwdMsg"><b>From:</b> x@vendor.example</div>`)).toBe(true);
  });
});

describe('advertisingReason — почему письмо не обращение', () => {
  it('реклама по тексту и рассылка по подвалу — с понятной причиной', () => {
    expect(advertisingReason('product.example.com без SEO? Пора заняться', PROMO_AD.seo, null)).toBe('реклама по тексту');
    expect(advertisingReason('Вебинар', 'Приглашаем на встречу. Чтобы отписаться от этой рассылки, нажмите', null))
      .toBe('рассылка: подвал со ссылкой отписки');
    expect(advertisingReason('Не открывается отчёт', 'Добрый день! Отчёт по койкам пустой.', null)).toBeNull();
  });

  it('пересланное письмо клиент прислал сам — признаки рекламы не проверяем', () => {
    expect(isForwardSubject('FW: Опрос рынка')).toBe(true);
    expect(isForwardSubject('Fwd: счёт')).toBe(true);
    expect(isForwardSubject('Пересл: заявка')).toBe(true);
    expect(isForwardSubject('Re: настройка')).toBe(false);
    expect(advertisingReason('Fwd: это от вас?', PROMO_AD.seo, null)).toBeNull();
  });

  it('поддельное «Re:» рекламу не прячет', () => {
    expect(advertisingReason('Re: how to run successful business', 'Hi! Are you interested in developing an app?', null))
      .toBe('реклама по тексту');
  });
});
