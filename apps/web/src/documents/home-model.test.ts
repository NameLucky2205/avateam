import { describe, expect, it } from 'vitest';
import type { WorkflowHome, WorkflowHomeCase } from '@avateam/shared';
import { buildRows, dueBucketMatch, isOrphanInvoice, matches, moneyCountedInDeals, onecPartyTitle, orphanSummary, parseSearch, shortParty, waitingOf, type SearchDict } from './home-model';

const TODAY = '2026-10-12';
const dict: SearchDict = {
  stages: [{ key: 'offer', name: 'Коммерческое предложение' }],
  types: ['Поставка', 'Услуги'],
  regions: ['Якутия', 'Хабаровский край'],
  cities: ['Якутск', 'Мирный'],
  managers: ['Анна Петрова'],
  caseIds: new Set([2148]),
};

describe('поиск обычными словами', () => {
  it('город и просрочка становятся двумя фильтрами', () => {
    const parsed = parseSearch('якутск просрочка', dict, TODAY);
    expect(parsed.filters).toEqual({ city: 'Якутск', pay: 'overdue' });
    expect(parsed.rest).toBe('');
  });

  it('вид договора и сумма с «тыс»', () => {
    expect(parseSearch('поставки больше 500 тыс', dict, TODAY).filters).toEqual({ min: '500000', type: 'Поставка' });
    expect(parseSearch('от 1 500 000', dict, TODAY).filters).toEqual({ min: '1500000' });
    expect(parseSearch('до 2 млн', dict, TODAY).filters).toEqual({ max: '2000000' });
  });

  it('регион не путается с городом по общему началу слова', () => {
    expect(parseSearch('якутия', dict, TODAY).filters).toEqual({ region: 'Якутия' });
    expect(parseSearch('в якутске', dict, TODAY).filters).toEqual({ city: 'Якутск' });
  });

  it('мои, срок на этой неделе, месяц по названию', () => {
    expect(parseSearch('мои срок на этой неделе', dict, TODAY).filters).toEqual({ mgr: 'me', due: 'week' });
    expect(parseSearch('срок в ноябре', dict, TODAY).filters).toEqual({ due: 'm:2026-11' });
    expect(parseSearch('в феврале', dict, TODAY).filters).toEqual({ due: 'm:2027-02' });
  });

  it('номер известной сделки открывает её, номер счёта уводит во вкладку счетов', () => {
    expect(parseSearch('2148', dict, TODAY)).toMatchObject({ openId: 2148, filters: {} });
    expect(parseSearch('счёт 451', dict, TODAY)).toMatchObject({ tab: 'invoices', filters: { text: '451' } });
  });

  it('ИНН и незнакомые слова', () => {
    expect(parseSearch('7700000016', dict, TODAY).filters).toEqual({ inn: '7700000016' });
    expect(parseSearch('полярная звезда', dict, TODAY).filters).toEqual({ text: 'полярная звезда' });
  });

  it('менеджер по фамилии и этап', () => {
    expect(parseSearch('петровой коммерческое', dict, TODAY).filters).toEqual({ mgr: 'Анна Петрова', stage: 'offer' });
  });
});

const baseCase = (patch: Partial<WorkflowHomeCase>): WorkflowHomeCase => ({
  id: 1, kind: 'contract', title: 'Поставка ИБП', stage: 'active', stageName: 'Действующий', stageColor: '#5a9e4f', stageActive: true,
  partyId: 10, assignees: [{ id: 5, name: 'Анна Петрова' }], amount: 1000, amountFromField: false, currency: 'RUB', contractKind: 'Поставка',
  invoiced: 1000, paid: 0, unallocated: null, debt: 1000, invoiceCount: 1, plannedDueAt: null, createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-10T00:00:00Z',
  ...patch,
});

describe('строки входного экрана', () => {
  const data: WorkflowHome = {
    cases: [baseCase({}), baseCase({ id: 2, debt: 0, paid: 500, invoiced: 500 }), baseCase({ id: 3, invoiceCount: 0, debt: null, invoiced: 0, paid: null })],
    invoices: [
      { id: 100, number: '451', issuedAt: '2026-09-01', dueAt: '2026-10-09', amount: 1000, paid: 0, currency: 'RUB', partyId: 10, caseId: 1, onecContract: null },
      { id: 101, number: '452', issuedAt: '2026-09-15', dueAt: '2026-10-20', amount: 500, paid: 500, currency: 'RUB', partyId: 10, caseId: 2, onecContract: null },
      { id: 102, number: '453', issuedAt: '2026-10-01', dueAt: '2026-10-13', amount: 300, paid: 100, currency: 'RUB', partyId: 10, caseId: null, onecContract: null },
    ],
    parties: [{ id: 10, title: 'ООО «Север»', inn: '7700000016', city: 'Якутск', region: 'Якутия', lat: 62.03, lon: 129.73 }],
    stages: { deal: [], contract: [] }, truncated: { deal: 0, contract: 0 }, limit: 2500,
  };
  const rows = buildRows(data, TODAY);

  it('оплата сделки: просрочено, оплачено, счёта нет', () => {
    expect(rows.deal.map(row => row.pay)).toEqual(['overdue', 'paid', 'none']);
    expect(rows.deal[0]).toMatchObject({ overdue: 1000, nextDue: '2026-10-09' });
  });

  it('сделки и договоры в одной вкладке, фильтр «Запись» их разделяет', () => {
    const mixed = buildRows({ ...data, cases: [...data.cases, baseCase({ id: 4, kind: 'deal', invoiceCount: 0, debt: null, invoiced: 0, paid: null })] }, TODAY);
    expect(mixed.deal).toHaveLength(4);
    expect(mixed.deal.filter(row => matches(row, { kind: 'deal' }, 'deal', TODAY, null)).map(row => row.id)).toEqual([4]);
    expect(mixed.deal.filter(row => matches(row, { kind: 'contract' }, 'deal', TODAY, null))).toHaveLength(3);
  });

  it('счёт с частичной оплатой ждёт остаток', () => {
    expect(rows.invoices.find(row => row.id === 102)).toMatchObject({ pay: 'partial', rest: 200 });
  });

  it('клиент собирает долг и просрочку по всем своим счетам', () => {
    expect(rows.clients).toHaveLength(1);
    expect(rows.clients[0]).toMatchObject({ debt: 1200, overdue: 1000, nextDue: '2026-10-09', contracts: 3, sum: 3000, worst: 'overdue' });
  });

  // Жучок №145: долг клиента больше суммы его сделок — из-за счетов без договора ERP.
  it('долг клиента по счетам без договора ERP виден отдельно', () => {
    expect(rows.clients[0]).toMatchObject({ debt: 1200, debtOutside: 200 });
  });

  it('дела на сегодня: напоминание о просрочке и ближайший срок', () => {
    expect(rows.today.map(item => [item.group, item.id])).toEqual([['overdue', 'inv-100'], ['soon', 'inv-102']]);
    expect(rows.today[0]).toMatchObject({ title: 'Север' });
  });

  it('просрочка больше двух недель уходит в «Позвонить»', () => {
    const late = buildRows({ ...data, invoices: [{ ...data.invoices[0]!, dueAt: '2026-09-20' }] }, TODAY);
    expect(late.today.map(item => [item.group, item.id])).toEqual([['call', 'inv-100']]);
  });

  it('фильтр «ждём» включает частично оплаченные, «мои» — по имени зрителя', () => {
    const invoice = rows.invoices.find(row => row.id === 102)!;
    expect(matches(invoice, { pay: 'wait' }, 'invoices', TODAY, null)).toBe(true);
    expect(matches(rows.deal[0]!, { mgr: 'me' }, 'deal', TODAY, 5)).toBe(true);
    expect(matches(rows.deal[0]!, { mgr: 'me' }, 'deal', TODAY, 6)).toBe(false);
  });

  it('сроки: неделя до воскресенья, следующий месяц', () => {
    expect(dueBucketMatch('week', '2026-10-18', TODAY)).toBe(true);
    expect(dueBucketMatch('week', '2026-10-19', TODAY)).toBe(false);
    expect(dueBucketMatch('next', '2026-11-03', TODAY)).toBe(true);
  });
});

describe('короткое имя клиента', () => {
  it('берёт название в кавычках или снимает форму собственности', () => {
    expect(shortParty('ООО «Север»')).toBe('Север');
    expect(shortParty('ИП Иванов Иван Иванович')).toBe('Иванов Иван Иванович');
    expect(shortParty('Горэнерго')).toBe('Горэнерго');
  });
});

describe('деньги договора, связанного со сделкой', () => {
  it('договор из денег сделки помечен — итог не сложит его второй раз', () => {
    const deal = baseCase({ id: 1, kind: 'deal', moneyOfContracts: [2] });
    const contract = baseCase({ id: 2, kind: 'contract' });
    const other = baseCase({ id: 3, kind: 'contract' });
    expect([...moneyCountedInDeals([{ c: deal }, { c: contract }, { c: other }])]).toEqual([2]);
  });
  it('договор сам не «забирает» деньги других договоров', () => {
    expect(moneyCountedInDeals([{ c: baseCase({ id: 2, kind: 'contract', moneyOfContracts: [5] }) }, { c: null }]).size).toBe(0);
  });
});

// L1, аудит 16.10.2026: у сделки со связанными договорами просрочка терялась.
describe('сделка со связанным договором: просрочка', () => {
  const invoice = (id: number, caseId: number, dueAt: string) =>
    ({ id, number: String(id), issuedAt: '2026-09-01', dueAt, amount: 1000, paid: 0, currency: 'RUB', partyId: 10, caseId, onecContract: null });
  const deal = baseCase({ id: 1, kind: 'deal', moneyOfContracts: [21], invoiced: 2000, debt: 2000, invoiceCount: 2 });
  const data: WorkflowHome = {
    cases: [deal], invoices: [invoice(100, 1, '2026-10-20'), invoice(101, 21, '2026-10-01')],
    parties: [], stages: { deal: [], contract: [] }, truncated: { deal: 0, contract: 0 }, limit: 2500,
  };
  const rows = buildRows(data, TODAY);

  it('берёт открытые счета и свои, и связанного договора', () => {
    expect(rows.deal[0]).toMatchObject({ pay: 'overdue', overdue: 1000, nextDue: '2026-10-01' });
  });

  it('счёт договора без своей строки в списке относится к сделке', () => {
    expect(rows.invoices.find(row => row.id === 101)?.c?.id).toBe(1);
  });
});

// H3, аудит 16.10.2026: счета 1С без клиента в ERP — отдельной группой у администратора.
describe('счёт клиента, которого нет в ERP', () => {
  const orphan = { id: 300, number: '77', issuedAt: '2026-10-01', dueAt: '2026-10-05', amount: 900, paid: 0, currency: 'RUB', partyId: null, caseId: null,
    onecContract: null, onecParty: { inn: '7700000001', name: 'ООО «Новый»' } };
  const rows = buildRows({ cases: [], invoices: [orphan], parties: [], stages: { deal: [], contract: [] }, truncated: { deal: 0, contract: 0 }, limit: 2500 }, TODAY);

  it('помечен, ищется по ИНН и названию из 1С и попадает в дела на сегодня', () => {
    const row = rows.invoices[0]!;
    expect(isOrphanInvoice(row)).toBe(true);
    expect(onecPartyTitle(orphan)).toBe('Новый');
    expect(matches(row, { text: '7700000001' }, 'invoices', TODAY, null)).toBe(true);
    expect(matches(row, { text: 'новый' }, 'invoices', TODAY, null)).toBe(true);
    expect(rows.today[0]).toMatchObject({ title: 'Новый', group: 'overdue' });
  });

  it('без названия в выгрузке подписывается ИНН', () => {
    expect(onecPartyTitle({ ...orphan, onecParty: { inn: '7700000001', name: null } })).toBe('ИНН 7700000001');
  });

  /**
   * Жучок №222: группа стояла под сотнями счетов, за «Показать ещё», и QA её
   * не нашёл. Полоса над таблицей считает по всем счетам вкладки: сколько
   * счетов, сколько разных клиентов 1С и сколько ждём.
   */
  it('сводка для полосы над таблицей: счета, разные клиенты 1С, ждём', () => {
    const many = buildRows({ cases: [], parties: [], stages: { deal: [], contract: [] }, truncated: { deal: 0, contract: 0 }, limit: 2500,
      invoices: [
        orphan,
        { ...orphan, id: 301, paid: 900 },                                              // оплачен — в «ждём» не идёт
        { ...orphan, id: 302, onecParty: { inn: null, name: 'ИП Петров' } },             // без ИНН — по названию
        { ...orphan, id: 303, onecParty: { inn: null, name: ' ип петров ' } },           // тот же клиент
        { ...orphan, id: 304, currency: 'USD', onecParty: { inn: '7700000002', name: 'ООО «Валюта»' } }, // валюту не складываем
        { ...orphan, id: 305, onecParty: null, partyId: null },                          // не из этой группы
        { ...orphan, id: 306, issuedAt: '2021-04-01', dueAt: '2021-04-08' },             // до 2023 — сверить с 1С, не «ждём»
      ] }, TODAY);
    expect(orphanSummary(many.invoices)).toEqual({ invoices: 6, clients: 3, debt: 2700,
      currencies: [{ currency: 'RUB', debt: 2700 }, { currency: 'USD', debt: 900 }] });
    expect(orphanSummary(rows.invoices.filter(row => !isOrphanInvoice(row)))).toBeNull();
  });
});

/**
 * Жучки №110, №144: договоры 2019 г. в этапе «Завершён» числились должниками —
 * «Ждём 4 100», «просрочка 2816 дн», оплата «просрочено». Закрытая карточка —
 * не повод звонить клиенту (окно сделки «Сейчас нужно» для неё уже молчит):
 * её неоплаченный счёт 1С — расхождение, которое сверяют с 1С. В «Ждём» и
 * «просрочено» он не входит, но и не пропадает: состояние «сверить с 1С».
 */
describe('закрытая карточка с неоплаченным счётом 1С', () => {
  const data: WorkflowHome = {
    cases: [
      baseCase({}),
      baseCase({ id: 2, title: 'Договор КЭП № 17 от 24-01-2019', stage: 'finished', stageName: 'Завершён', stageActive: false,
        invoiced: 4100, paid: 0, debt: 4100, createdAt: '2019-01-24T08:47:03Z' }),
    ],
    invoices: [
      { id: 100, number: '451', issuedAt: '2026-09-01', dueAt: '2026-10-09', amount: 1000, paid: 0, currency: 'RUB', partyId: 10, caseId: 1, onecContract: null },
      { id: 101, number: '17', issuedAt: '2019-01-24', dueAt: '2019-01-31', amount: 4100, paid: 0, currency: 'RUB', partyId: 10, caseId: 2, onecContract: null },
      { id: 102, number: '453', issuedAt: '2026-10-01', dueAt: '2026-10-13', amount: 300, paid: 100, currency: 'RUB', partyId: 10, caseId: null, onecContract: null },
    ],
    parties: [{ id: 10, title: 'ООО «Север»', inn: '7700000016', city: 'Якутск', region: 'Якутия', lat: 62.03, lon: 129.73 }],
    stages: { deal: [], contract: [] }, truncated: { deal: 0, contract: 0 }, limit: 2500,
  };
  const rows = buildRows(data, TODAY);
  const closed = rows.deal.find(row => row.id === 2)!;
  const closedInvoice = rows.invoices.find(row => row.id === 101)!;

  it('строка карточки — «сверить с 1С», без просрочки', () => {
    expect(closed).toMatchObject({ pay: 'closed', overdue: 0 });
    expect(rows.deal.find(row => row.id === 1)).toMatchObject({ pay: 'overdue', overdue: 1000 });
  });

  it('её счёт во вкладке «Счета» — тоже «сверить с 1С»: одно состояние на всех вкладках', () => {
    expect(closedInvoice).toMatchObject({ pay: 'closed', rest: 4100 });
  });

  it('в «Ждём» строк и клиента не входит, но у клиента видна отдельно', () => {
    expect(waitingOf(closed)).toBe(0);
    expect(waitingOf(closedInvoice)).toBe(0);
    expect(waitingOf(rows.deal.find(row => row.id === 1)!)).toBe(1000);
    expect(rows.clients[0]).toMatchObject({ debt: 1200, overdue: 1000, debtClosed: 4100, worst: 'overdue' });
  });

  it('в «Дела на сегодня» и «Позвонить» не попадает', () => {
    expect(rows.today.map(item => item.id)).not.toContain('inv-101');
  });

  it('находится фильтром «Оплата: сверить с 1С» и не находится «просрочено»', () => {
    expect(matches(closed, { pay: 'closed' }, 'deal', TODAY, null)).toBe(true);
    expect(matches(closed, { pay: 'overdue' }, 'deal', TODAY, null)).toBe(false);
    expect(matches(closedInvoice, { pay: 'closed' }, 'invoices', TODAY, null)).toBe(true);
  });

  it('оплаченный счёт закрытой карточки — просто «оплачено»', () => {
    const paid = buildRows({ ...data, cases: [{ ...data.cases[1]!, paid: 4100, debt: 0 }], invoices: [{ ...data.invoices[1]!, paid: 4100 }] }, TODAY);
    expect(paid.invoices[0]!.pay).toBe('paid');
    expect(paid.deal[0]!.pay).toBe('paid');
  });

  it('клиент, у которого осталась только закрытая карточка с долгом, — «сверить с 1С», не должник', () => {
    const only = buildRows({ ...data, cases: [data.cases[1]!], invoices: [data.invoices[1]!] }, TODAY);
    expect(only.clients[0]).toMatchObject({ debt: 0, overdue: 0, debtClosed: 4100, worst: 'closed' });
  });

  // «Успешно» у сделки — тоже нерабочий этап, но деньги выигранной сделки ждут.
  it('выигранная сделка с просроченным счётом — по-прежнему «просрочено»', () => {
    const won = buildRows({ ...data, cases: [baseCase({ id: 5, kind: 'deal', stage: 'won', stageName: 'Успешно', stageActive: false })],
      invoices: [{ ...data.invoices[0]!, caseId: 5 }] }, TODAY);
    expect(won.deal[0]).toMatchObject({ pay: 'overdue', overdue: 1000, closedDebt: 0 });
    expect(won.invoices[0]!.pay).toBe('overdue');
  });

  // Ревью: договор закрывают, когда работа сдана, а последний счёт ещё в сроке — его ждём.
  it('счёт закрытого договора со сроком впереди — «ждём», а не «сверить с 1С»', () => {
    const fresh = buildRows({ ...data, cases: [data.cases[1]!], invoices: [{ ...data.invoices[1]!, issuedAt: '2026-10-10', dueAt: '2026-10-20' }] }, TODAY);
    expect(fresh.invoices[0]!.pay).toBe('wait');
    expect(fresh.deal[0]).toMatchObject({ pay: 'wait', closedDebt: 0 });
  });

  // Ревью: договора может не быть в списке карточек (чужой исполнитель, предел выдачи) — признак приходит со счётом.
  it('сделка узнаёт закрытый договор по признаку счёта, даже без его строки в списке', () => {
    const deal = baseCase({ id: 6, kind: 'deal', moneyOfContracts: [2], invoiced: 4100, debt: 4100 });
    const rows2 = buildRows({ ...data, cases: [deal], invoices: [{ ...data.invoices[1]!, ownerClosed: true }] }, TODAY);
    expect(rows2.deal[0]).toMatchObject({ pay: 'closed', closedDebt: 4100 });
    expect(rows2.invoices[0]!.pay).toBe('closed');
    expect(matches(rows2.deal[0]!, { due: 'past' }, 'deal', TODAY, null)).toBe(false);
  });

  it('фильтр «сверить с 1С» находит и строку, где закрытый договор — лишь часть долга', () => {
    const deal = baseCase({ id: 6, kind: 'deal', moneyOfContracts: [1, 2], invoiced: 5100, debt: 5100, invoiceCount: 2 });
    const mixed = buildRows({ ...data, cases: [deal, data.cases[0]!, data.cases[1]!], invoices: [data.invoices[0]!, data.invoices[1]!] }, TODAY);
    expect(matches(mixed.deal.find(item => item.id === 6)!, { pay: 'closed' }, 'deal', TODAY, null)).toBe(true);
    expect(matches(mixed.clients[0]!, { pay: 'closed' }, 'clients', TODAY, null)).toBe(true);
  });

  it('у сделки со связанными договорами в «Ждём» не идёт только часть закрытого договора', () => {
    const deal = baseCase({ id: 6, kind: 'deal', moneyOfContracts: [1, 2], invoiced: 5100, debt: 5100, invoiceCount: 2 });
    const mixed = buildRows({ ...data, cases: [deal, data.cases[0]!, data.cases[1]!], invoices: [data.invoices[0]!, data.invoices[1]!] }, TODAY);
    const row = mixed.deal.find(item => item.id === 6)!;
    expect(row).toMatchObject({ pay: 'overdue', overdue: 1000, closedDebt: 4100, nextDue: '2026-10-09' });
    expect(waitingOf(row)).toBe(1000);
  });
});

/**
 * Решение владельца 21.10.2026: неоплаченные по данным 1С счета 2019–2022 гг.
 * без договора ERP (на боевом 261 счёт, ~16 млн ₽) — не долг, а «сверить с
 * 1С»: их оплатили без ссылки на счёт, зачли или списали — это знает 1С.
 */
describe('счёт 1С до 2023 года без договора ERP', () => {
  const party = { id: 10, title: 'ООО «Север»', inn: '7700000016', city: 'Якутск', region: 'Якутия', lat: 62.03, lon: 129.73 };
  const legacy = { id: 400, number: '12', issuedAt: '2020-03-02', dueAt: '2020-03-10', amount: 50_000, paid: 0, currency: 'RUB', partyId: 10, caseId: null, onecContract: null };
  const fresh = { ...legacy, id: 401, number: '13', issuedAt: '2023-01-10', dueAt: '2023-01-17', amount: 7000 };
  const data: WorkflowHome = { cases: [], invoices: [legacy, fresh], parties: [party], stages: { deal: [], contract: [] }, truncated: { deal: 0, contract: 0 }, limit: 2500 };
  const rows = buildRows(data, TODAY);
  const old = rows.invoices.find(row => row.id === 400)!;

  it('«сверить с 1С» с пометкой legacy; счёт с 2023 года — по-прежнему просрочен', () => {
    expect(old).toMatchObject({ pay: 'closed', legacy: true, rest: 50_000 });
    expect(rows.invoices.find(row => row.id === 401)).toMatchObject({ pay: 'overdue', legacy: false });
  });

  it('в «Ждём», просрочку и долг клиента не входит — у клиента отдельной суммой', () => {
    expect(waitingOf(old)).toBe(0);
    expect(rows.clients[0]).toMatchObject({ debt: 7000, overdue: 7000, debtOutside: 7000, debtClosed: 0, debtLegacy: 50_000, worst: 'overdue' });
  });

  it('в «Дела на сегодня» и «Позвонить» не попадает', () => {
    expect(rows.today.map(item => item.id)).toEqual(['inv-401']);
  });

  it('находится своим фильтром «до 2023» и общим «сверить с 1С», не находится «просрочено»', () => {
    expect(matches(old, { pay: 'legacy' }, 'invoices', TODAY, null)).toBe(true);
    expect(matches(old, { pay: 'closed' }, 'invoices', TODAY, null)).toBe(true);
    expect(matches(old, { pay: 'overdue' }, 'invoices', TODAY, null)).toBe(false);
    expect(matches(rows.invoices.find(row => row.id === 401)!, { pay: 'legacy' }, 'invoices', TODAY, null)).toBe(false);
    expect(matches(rows.clients[0]!, { pay: 'legacy' }, 'clients', TODAY, null)).toBe(true);
  });

  it('оплаченный старый счёт — просто «оплачено»; со сделкой ERP правило не действует', () => {
    const other = buildRows({ ...data, invoices: [{ ...legacy, paid: 50_000 }, { ...legacy, id: 402, caseId: 77 }] }, TODAY);
    expect(other.invoices[0]).toMatchObject({ pay: 'paid', legacy: false });
    expect(other.invoices[1]).toMatchObject({ pay: 'overdue', legacy: false });
  });

  it('клиент, у которого только старые счета, — «сверить с 1С», не должник', () => {
    const only = buildRows({ ...data, invoices: [legacy] }, TODAY);
    expect(only.clients[0]).toMatchObject({ debt: 0, overdue: 0, debtLegacy: 50_000, worst: 'closed' });
  });
});

// GitLab #126: «120/26» в поиске Документооборота давал 0 результатов.
describe('поиск договора по номеру', () => {
  const rows = buildRows({ cases: [baseCase({ id: 60851, title: 'QA-TEST П3 договор', contractNumber: '120/26' })], invoices: [], parties: [],
    stages: { deal: [], contract: [] }, truncated: { deal: 0, contract: 0 }, limit: 2500 }, TODAY);

  it('строка дела находится по номеру договора из карточки', () => {
    const row = rows.deal.find(item => item.id === 60851)!;
    expect(parseSearch('120/26', dict, TODAY).filters).toEqual({ text: '120/26' });
    expect(matches(row, { text: '120/26' }, 'deal', TODAY, null)).toBe(true);
    expect(matches(row, { text: '121/26' }, 'deal', TODAY, null)).toBe(false);
  });
});
