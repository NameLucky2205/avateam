import { describe, expect, it } from 'vitest';
import { allocatePayments, partyGeo, partyPlace, planAmount, receivedMoney, type AllocInvoice } from './home-calc.js';

describe('город и регион контрагента', () => {
  it('берёт город и регион из сверки DaData и называет Якутию по-человечески', () => {
    expect(partyPlace({ dadataCity: 'Якутск', dadataRegion: 'Респ Саха /Якутия/' })).toEqual({ city: 'Якутск', region: 'Якутия' });
  });

  it('без сверки разбирает адрес текстом', () => {
    expect(partyPlace({ address: '678170, Респ Саха /Якутия/, г Мирный, ул Ленина, д 1' })).toEqual({ city: 'Мирный', region: 'Якутия' });
    expect(partyPlace({ address: '680000, Хабаровский край, г. Хабаровск, ул. Муравьёва-Амурского, 5' })).toEqual({ city: 'Хабаровск', region: 'Хабаровский край' });
    expect(partyPlace({ address: 'Иркутская обл, г Иркутск' })).toEqual({ city: 'Иркутск', region: 'Иркутская обл.' });
  });

  it('у городов федерального значения регион совпадает с городом', () => {
    expect(partyPlace({ address: '125009, г Москва, ул Тверская, д 7' })).toEqual({ city: 'Москва', region: 'Москва' });
  });

  it('без адреса не придумывает ни города, ни региона', () => {
    expect(partyPlace({ address: 'ул Ленина, д 1' })).toEqual({ city: null, region: null });
    expect(partyPlace({})).toEqual({ city: null, region: null });
  });
});

describe('координаты контрагента для карты', () => {
  it('читает строки DaData и отбрасывает пустые и нулевые', () => {
    expect(partyGeo('62.0278', '129.7042')).toEqual({ lat: 62.0278, lon: 129.7042 });
    expect(partyGeo('', '129.7')).toBeNull();
    expect(partyGeo(null, undefined)).toBeNull();
    expect(partyGeo('0', '0')).toBeNull();
    expect(partyGeo('95', '10')).toBeNull();
  });
});

const invoice = (id: number, amount: number | null, dueAt: string, explicitPaid = 0, contractKey: string | null = 'k:1'): AllocInvoice =>
  ({ id, contractKey, amount, explicitPaid, currency: 'RUB', dueAt, issuedAt: dueAt });

describe('оплата по счетам', () => {
  it('поступление по договору без ссылки на счёт гасит счета от самого раннего срока', () => {
    const paid = allocatePayments([invoice(1, 100, '2026-10-20'), invoice(2, 100, '2026-09-01')],
      new Map([['k:1', { total: 150, linked: 0, currencies: ['RUB'] }]]));
    expect(paid.get(2)).toBe(100);
    expect(paid.get(1)).toBe(50);
  });

  it('явно указанная оплата счёта не считается второй раз', () => {
    const paid = allocatePayments([invoice(1, 100, '2026-09-01', 100), invoice(2, 100, '2026-10-01')],
      new Map([['k:1', { total: 130, linked: 100, currencies: ['RUB'] }]]));
    expect(paid.get(1)).toBe(100);
    expect(paid.get(2)).toBe(30);
  });

  it('строка по договору Б со ссылкой на счёт договора А засчитывается только счёту А', () => {
    // 1С отнесла 100 к счёту 1 договора А, а саму строку провела по договору Б.
    // Эти 100 уже лежат в оплате счёта 1 — в пул договора Б они не идут, иначе
    // одни и те же деньги гасят два счёта (на боевом 156 строк на 16,99 млн ₽).
    const paid = allocatePayments([invoice(1, 100, '2026-09-01', 100, 'k:A'), invoice(2, 100, '2026-09-01', 0, 'k:B')],
      new Map([['k:B', { total: 100, linked: 100, currencies: [] }]]));
    expect(paid.get(1)).toBe(100);
    expect(paid.get(2)).toBe(0);
  });

  it('по своему счёту и без ссылки: по договору разносится только строка без ссылки', () => {
    // 100 — со ссылкой на счёт 1 того же договора, 50 — без ссылки.
    const paid = allocatePayments([invoice(1, 100, '2026-09-01', 100), invoice(2, 100, '2026-10-01')],
      new Map([['k:1', { total: 150, linked: 100, currencies: ['RUB'] }]]));
    expect(paid.get(1)).toBe(100);
    expect(paid.get(2)).toBe(50);
  });

  it('оплата нашего счёта, проведённая по чужому договору, не съедает наши деньги без ссылки', () => {
    // Счёт 1 оплачен строкой договора А со ссылкой на него; по нашему договору пришло 50 без ссылки.
    const paid = allocatePayments([invoice(1, 100, '2026-09-01', 100), invoice(2, 100, '2026-10-01')],
      new Map([['k:1', { total: 50, linked: 0, currencies: ['RUB'] }]]));
    expect(paid.get(1)).toBe(100);
    expect(paid.get(2)).toBe(50);
  });

  it('валюта поступлений не совпала — остаётся только явная оплата', () => {
    const paid = allocatePayments([invoice(1, 100, '2026-09-01', 20)], new Map([['k:1', { total: 100, linked: 0, currencies: ['USD'] }]]));
    expect(paid.get(1)).toBe(20);
  });

  it('счёт без суммы не гасится и не ломает остальные', () => {
    const paid = allocatePayments([invoice(1, null, '2026-09-01', 0, 'k:2'), invoice(2, 100, '2026-09-01', 0, null)],
      new Map([['k:2', { total: 50, linked: 0, currencies: ['RUB'] }]]));
    expect(paid.get(1)).toBe(0);
    expect(paid.get(2)).toBe(0);
  });
});

describe('план суммы карточки', () => {
  it('сумма из условий сделки главнее поля «Сумма» карточки, даже нулевая', () => {
    expect(planAmount(300, 500)).toEqual({ amount: 300, fromField: false });
    expect(planAmount(0, 500)).toEqual({ amount: 0, fromField: false });
  });

  it('без условий берёт поле «Сумма»: число или строку из цифр', () => {
    expect(planAmount(null, 500)).toEqual({ amount: 500, fromField: true });
    expect(planAmount(null, '1250.50')).toEqual({ amount: 1250.5, fromField: true });
  });

  it('текст, пустое значение и объект в поле — не сумма', () => {
    for (const value of ['12 000 руб', '', ' 15', null, undefined, { value: 1 }, true]) {
      expect(planAmount(null, value)).toEqual({ amount: null, fromField: false });
    }
  });

  // Жучок №144: тестовая сделка на «−1 000 ₽» попала в «Новые за 30 дней: на −1 000 ₽».
  it('отрицательное число и 16-значная опечатка в поле — не сумма (GitLab #92, #144)', () => {
    expect(planAmount(null, -1000)).toEqual({ amount: null, fromField: false });
    expect(planAmount(null, '-1000')).toEqual({ amount: null, fromField: false });
    expect(planAmount(null, 1_234_567_890_123_456)).toEqual({ amount: null, fromField: false });
    expect(planAmount(null, '1234567890123456')).toEqual({ amount: null, fromField: false });
    expect(planAmount(null, 0)).toEqual({ amount: 0, fromField: true });
  });
});

describe('получено по карточке', () => {
  it('получено — сумма разнесённой по счетам оплаты; поступления сверх неё — отдельно', () => {
    // #14804 на проде 16.10.2026: поступления по договору шире оплаты его счетов.
    expect(receivedMoney([30, 0, null], 130, true)).toEqual({ paid: 30, unallocated: 100 });
    expect(receivedMoney([100], null, true)).toEqual({ paid: 100, unallocated: null });
  });

  it('счетов нет — получено неизвестно, а поступления целиком аванс', () => {
    expect(receivedMoney([], 500, true)).toEqual({ paid: null, unallocated: 500 });
  });

  it('оплата счёта ссылкой из чужого договора не делает «не разнесено» отрицательным', () => {
    expect(receivedMoney([100], 40, true)).toEqual({ paid: 100, unallocated: 0 });
  });

  it('валюты расходятся — нет данных, а не ноль', () => {
    expect(receivedMoney([30], 130, false)).toEqual({ paid: null, unallocated: null });
  });
});
