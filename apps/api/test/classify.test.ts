import { describe, it, expect } from 'vitest';
import { classifyMail, CATEGORY_LABELS } from '../src/email/classify.js';

/**
 * Раскладка почты по полкам. Ошибка в одну сторону терпима — уведомление
 * попадёт в переписку; ошибка в другую опаснее: письмо клиента, уехавшее в
 * «Рассылки», человек не увидит. Поэтому «переписка» — состояние по умолчанию,
 * и в неё попадает всё, в чём нет явных признаков массовости.
 */
describe('соцсети', () => {
  it('узнаёт площадки, включая поддомены', () => {
    expect(classifyMail('updates-noreply@linkedin.com', 'Новый контент')).toBe('social');
    expect(classifyMail('noreply@mail.instagram.com', 'Вам ответили')).toBe('social');
    expect(classifyMail('noreply@facebookmail.com', 'Уведомление')).toBe('social');
    expect(classifyMail('robot@vk.com', 'Сообщение')).toBe('social');
  });

  it('соцсеть остаётся соцсетью, даже если письмо выглядит рассылкой', () => {
    // У LinkedIn и уведомления, и дайджесты — человеку нужна одна полка.
    expect(classifyMail('news@linkedin.com', 'Ваш еженедельный дайджест')).toBe('social');
  });
});

describe('рассылки', () => {
  it('заголовок отписки — главный признак', () => {
    expect(classifyMail('anna@shop.ru', 'Новинки сезона', { listUnsubscribe: true })).toBe('newsletter');
    expect(classifyMail('anna@shop.ru', 'Новинки сезона', { bulk: true })).toBe('newsletter');
  });

  it('узнаёт по словам в теме', () => {
    expect(classifyMail('mail@x.ru', 'Дайджест новостей за неделю')).toBe('newsletter');
    expect(classifyMail('mail@x.ru', 'Скидка 30% только сегодня')).toBe('newsletter');
    expect(classifyMail('mail@x.ru', 'Приглашаем на вебинар')).toBe('newsletter');
  });
});

describe('непрошеные предложения (жучок №216)', () => {
  // Темы — как у писем из ящика поддержки 15.10.2026 и 18.10.2026; адреса и
  // домены обезличены.
  it('«Коммерческое предложение от <домен>» — рассылка, с любого адреса', () => {
    expect(classifyMail('kp@s3.site-spravka.example', '[KP3/65-269] Коммерческое предложение от site-spravka.example')).toBe('newsletter');
    expect(classifyMail('kp@site-spravka.example', '[KP/63-269] Коммерческое предложение от site-spravka.example')).toBe('newsletter');
  });

  it('продажа домена — рассылка, даже с «Re:» и случайным адресом', () => {
    expect(classifyMail('x7k2qp9m@freemail.example', 'Re: the domain shop24.com is for sale')).toBe('newsletter');
    expect(classifyMail('ivan@freemail.example', 'Домен clinic.ru продаётся')).toBe('newsletter');
  });

  it('КП от организации, просьба прислать КП, КП от даты — переписка', () => {
    expect(classifyMail('sales@supplier.ru', 'Коммерческое предложение от ООО «Ромашка»')).toBe('personal');
    expect(classifyMail('glavvrach@crb.example', 'Прошу направить коммерческое предложение')).toBe('personal');
    expect(classifyMail('glavvrach@crb.example', 'Коммерческое предложение от 15.10.2026')).toBe('personal');
    expect(classifyMail('it@crb.example', 'Re: перенос домена crb.example на новый сервер')).toBe('personal');
  });
});

describe('уведомления сервисов', () => {
  it('роботы без признаков рассылки', () => {
    expect(classifyMail('notifications@analytics.wix.com', 'Обзор трафика для сайта')).toBe('service');
    expect(classifyMail('no-reply@github.com', 'Сборка завершилась ошибкой')).toBe('service');
    expect(classifyMail('billing@hosting.ru', 'Счёт за услуги')).toBe('service');
  });
});

describe('живая переписка', () => {
  it('обычный человек с обычной темой', () => {
    expect(classifyMail('contact@client.example.com', 'Договор подписан')).toBe('personal');
    expect(classifyMail('a.petrov@kontur.ru', 'Re: согласование')).toBe('personal');
  });

  it('пустой адрес не выбрасывает письмо из переписки', () => {
    expect(classifyMail('', 'Без отправителя')).toBe('personal');
  });

  it('деловые слова, похожие на рекламные, не роняют письмо в рассылки', () => {
    // Цена ошибки несимметрична: уведомление в переписке — мелкая помеха,
    // письмо клиента в «Рассылках» — потерянное письмо.
    expect(classifyMail('director@client.ru', 'Акционерное соглашение')).toBe('personal');
    expect(classifyMail('contact@client.example.com', 'Договор подписан')).toBe('personal');
    expect(classifyMail('buh@client.ru', 'Подписант со стороны заказчика')).toBe('personal');
  });
});

describe('названия полок', () => {
  it('у каждой категории есть человеческое название', () => {
    for (const [, label] of Object.entries(CATEGORY_LABELS)) expect(label.length).toBeGreaterThan(3);
  });
});
