import { describe, expect, it } from 'vitest';
import type { WorkflowCaseDetail, WorkflowInvoice } from '@avateam/shared';
import type { ContactHistory } from '../api';
import { caseFeed, casePath, clientLines, dayLabel, dm, draftInvoices, dueText, feedTime, invoiceLines, moneySummary, moneyText, nowItems } from './case-view';

const TODAY = '2026-10-10';
function invoice(id: number, patch: Partial<WorkflowInvoice> = {}): WorkflowInvoice {
  return { id, provider: 'onec', number: `${id}`, externalId: `inv-${id}`, externalContractId: 'c-1', issuedAt: '2026-09-20', dueAt: '2026-10-20',
    amount: 100_000, paidAmount: 0, currency: 'RUB', state: 'posted', syncedAt: '2026-10-10T06:00:00Z', match: 'contract', caseId: 7, ...patch };
}
const CAPABILITIES: WorkflowCaseDetail['capabilities'] = {
  canEdit: true, canGenerate: true, canSendEdo: false, edoReason: '', paymentDataComplete: true, templates: 1, canEditTemplates: false,
};
function detail(patch: Partial<WorkflowCaseDetail> = {}): WorkflowCaseDetail {
  return {
    record: { id: 7, kind: 'deal', title: 'Поставка', stage: 'work', stageName: 'В работе', stageColor: null, party: { id: 3, title: 'ООО «Север»' },
      assignees: [], amount: 200_000, currency: 'RUB', invoicedAmount: null, paidAmount: null, dueAt: null, updatedAt: '2026-10-08T00:00:00Z' },
    workflow: { revision: 1, amount: 200_000, currency: 'RUB', contactId: null, notes: '', paymentTerms: '', plannedDueAt: null, actualCompletedAt: null, updatedAt: null },
    party: { id: 3, title: 'ООО «Север»', fields: {} }, contacts: [], contracts: [], documents: [], invoices: [], payments: [], onecContracts: [], events: [],
    stages: [{ key: 'new', name: 'Новая', color: '', count: 0 }, { key: 'work', name: 'В работе', color: '', count: 0 }], stageActive: true,
    capabilities: CAPABILITIES,
    ...patch,
  };
}
/** Intl ставит неразрывные пробелы между разрядами; в ожиданиях пишем обычные. */
const sp = (text: string | undefined) => text?.replace(/\u00a0/g, ' ');
const clock = { time: (iso: string) => iso.slice(11, 16), day: (iso: string) => iso.slice(0, 10) };

describe('invoiceLines и moneySummary', () => {
  it('план и оплаты разных валют в окне сделки не образуют общую сумму', () => {
    const d = detail({ invoices: [
      invoice(1, { amount: 120, paidAmount: 10, dueAt: '2026-10-01' }),
      invoice(2, { currency: 'USD', amount: 80, paidAmount: 30, dueAt: '2026-10-03' }),
    ] });
    const sums = moneySummary(d, invoiceLines(d, TODAY));
    expect(sums).toMatchObject({ paid: 10, invoiced: 120, overdue: 110, notInvoiced: 0 });
    expect(sums.currencies).toEqual([
      expect.objectContaining({ currency: 'RUB', paid: 10, invoiced: 120, overdue: 110 }),
      expect.objectContaining({ currency: 'USD', paid: 30, invoiced: 80, overdue: 50 }),
    ]);
    expect(casePath(d, TODAY)[2]!.status).toBe('Просрочка 9 дн, ждём 110 ₽ · 50 USD');
  });

  it('путь сделки в долларах сохраняет валюту и центы, неизвестная валюта не подменяется рублями', () => {
    const d = detail({ record: { ...detail().record, currency: 'USD' }, invoices: [
      invoice(1, { currency: 'USD', amount: 80, paidAmount: 20.25, dueAt: '2026-11-03' }),
    ] });
    expect(casePath(d, TODAY)[2]!.status).toBe('Получено 20,25 USD из 80 USD');
    expect(moneyText(51, null)).toBe('51 без валюты');
  });

  it('долги по другим договорам отделяют валюты и просрочки закрытых счетов', () => {
    const d = detail({ invoices: [
      invoice(1, { match: 'client', currency: 'USD', amount: 30 }),
      invoice(2, { match: 'client', currency: 'EUR', amount: 45, ownerClosed: true, dueAt: '2019-01-31' }),
      invoice(3, { match: 'client', currency: 'RUB', amount: 100 }),
    ] });
    const client = clientLines(d, TODAY);
    expect(client.closed).toBe(0);
    expect(client.amounts).toEqual(expect.arrayContaining([
      expect.objectContaining({ currency: 'USD', debt: 30 }), expect.objectContaining({ currency: 'EUR', closed: 45, debt: 0 }),
      expect.objectContaining({ currency: 'RUB', debt: 100 }),
    ]));
  });

  it('делит счета на оплаченные, частичные, просроченные и ждущие; чужие и отменённые не берёт', () => {
    const d = detail({ invoices: [
      invoice(1, { paidAmount: 100_000 }),
      invoice(2, { dueAt: '2026-10-05', paidAmount: 40_000 }),
      invoice(3, { paidAmount: 10_000 }),
      invoice(4),
      invoice(5, { match: 'client' }),
      invoice(6, { state: 'cancelled' }),
    ] });
    const lines = invoiceLines(d, TODAY);
    expect(lines.map(line => [line.inv.id, line.state, line.late])).toEqual([[2, 'overdue', 5], [1, 'paid', 0], [3, 'partial', 0], [4, 'wait', 0]]);
    expect(moneySummary(d, lines)).toEqual({ plan: 200_000, invoiced: 400_000, paid: 150_000, overdue: 60_000, waiting: 190_000, closed: 0, notInvoiced: 0 });
  });

  // Жучки №110, №144: так же, как во входном экране, — у закрытой карточки не «Просрочен 2816 дн».
  it('договор закрыт — неоплаченный счёт «сверить с 1С», не просрочка и не «ждём»', () => {
    const base = detail();
    const d = detail({ record: { ...base.record, kind: 'contract', stage: 'finished', stageName: 'Завершён' }, stageActive: false,
      invoices: [invoice(1, { dueAt: '2019-01-31' }), invoice(2, { paidAmount: 100_000 })] });
    const lines = invoiceLines(d, TODAY);
    expect(lines.map(line => [line.inv.id, line.state, line.late])).toEqual([[1, 'closed', 0], [2, 'paid', 0]]);
    expect(moneySummary(d, lines)).toMatchObject({ overdue: 0, waiting: 0, closed: 100_000 });
    const pay = casePath(d, TODAY)[2]!;
    expect(pay.state).toBe('warn');
    expect(sp(pay.status)).toBe('Договор не в работе, не оплачено 100 000 ₽ — сверьте с 1С');
  });

  it('счёт закрытого договора со сроком впереди — «ждём»: последний счёт сданной работы ещё в сроке', () => {
    const base = detail();
    const d = detail({ record: { ...base.record, kind: 'contract' }, stageActive: false, invoices: [invoice(1, { dueAt: '2026-10-20' })] });
    expect(invoiceLines(d, TODAY).map(line => line.state)).toEqual(['wait']);
  });

  // Ревью: окно сделки должно знать о закрытом связанном договоре так же, как список.
  it('у сделки счёт закрытого связанного договора — «сверить с 1С», просрочка своего — первой в пути', () => {
    const d = detail({ invoices: [invoice(1, { dueAt: '2026-10-01' }), invoice(2, { caseId: 21, dueAt: '2019-01-31', ownerClosed: true })] });
    const lines = invoiceLines(d, TODAY);
    expect(lines.map(line => [line.inv.id, line.state])).toEqual([[2, 'closed'], [1, 'overdue']]);
    expect(moneySummary(d, lines)).toMatchObject({ overdue: 100_000, waiting: 0, closed: 100_000 });
    expect(sp(casePath(d, TODAY)[2]!.status)).toBe('Просрочка 9 дн, ждём 100 000 ₽');
  });

  it('«Клиент должен по другим договорам» — без счетов закрытых договоров, они отдельной суммой', () => {
    const d = detail({ invoices: [invoice(5, { match: 'client', caseId: 30 }), invoice(6, { match: 'client', caseId: 31, dueAt: '2019-01-31', ownerClosed: true })] });
    const client = clientLines(d, TODAY);
    expect(client.open.map(line => line.inv.id)).toEqual([5]);
    expect(client.closed).toBe(100_000);
  });

  // Решение владельца 21.10.2026: счёт клиента до 2023 года без договора ERP — «сверить с 1С», не долг.
  it('«Клиент должен по другим договорам» — без счетов до 2023 года без договора ERP, они отдельной суммой', () => {
    const d = detail({ invoices: [
      invoice(5, { match: 'client', caseId: null }),
      invoice(6, { match: 'client', caseId: null, issuedAt: '2020-02-01', dueAt: '2020-02-10', amount: 40_000 }),
      invoice(7, { match: 'client', caseId: 31, issuedAt: '2020-02-01', dueAt: '2020-02-10' }),
    ] });
    const client = clientLines(d, TODAY);
    expect(client.open.map(line => line.inv.id)).toEqual([7, 5]);
    expect(client).toMatchObject({ closed: 0, legacy: 40_000 });
    expect(invoiceLines(d, TODAY, 'client').find(line => line.inv.id === 6)).toMatchObject({ state: 'closed', legacy: true, late: 0 });
  });

  it('выигранная сделка («Успешно» — тоже не рабочий этап) просрочку показывает как раньше', () => {
    const lines = invoiceLines(detail({ stageActive: false, invoices: [invoice(1, { dueAt: '2026-10-01' })] }), TODAY);
    expect(lines.map(line => [line.state, line.late])).toEqual([['overdue', 9]]);
  });
});

describe('casePath', () => {
  it('без документов и счетов: договор и счёт ещё впереди', () => {
    expect(casePath(detail(), TODAY).map(point => [point.key, point.state])).toEqual([['contract', 'todo'], ['invoice', 'todo'], ['pay', 'todo'], ['done', 'todo'], ['closed', 'todo']]);
  });
  it('просрочка оплаты горит жёлтым с числом дней и суммой', () => {
    const path = casePath(detail({ invoices: [invoice(1, { dueAt: '2026-10-01' })] }), TODAY);
    expect(path[0]).toMatchObject({ state: 'ok', status: 'Найден в 1С' });
    expect(path[2]!.state).toBe('warn');
    expect(sp(path[2]!.status)).toBe('Просрочка 9 дн, ждём 100 000 ₽');
  });
  it('всё оплачено, работа сдана, этап закрыт — путь зелёный', () => {
    const d = detail({ invoices: [invoice(1, { paidAmount: 100_000 })], payments: [{ id: 1, number: '55', paidAt: '2026-10-02', amount: 100_000, currency: 'RUB', invoiceNumber: '1', invoiceId: 1 }],
      workflow: { ...detail().workflow, actualCompletedAt: '2026-10-03' }, stageActive: false });
    d.record.stageName = 'Успешно';
    const path = casePath(d, TODAY);
    expect(path.map(point => point.state)).toEqual(['ok', 'ok', 'ok', 'ok', 'ok']);
    expect(path[2]!.status).toBe('Получена 02.10.2026');
    expect(path[4]!.status).toBe('Успешно');
  });
  it('плановый срок прошёл — исполнение под вопросом', () => {
    expect(casePath(detail({ workflow: { ...detail().workflow, plannedDueAt: '2026-10-01' } }), TODAY)[3]).toMatchObject({ state: 'warn', status: 'План 01.10.2026 прошёл' });
  });
});

describe('nowItems', () => {
  it('просрочка — первым делом, с черновиком письма; близкий срок — на контроле', () => {
    const items = nowItems(detail({ invoices: [invoice(1, { dueAt: '2026-10-01' }), invoice(2, { dueAt: '2026-10-12' })] }), TODAY);
    expect(items.map(item => [item.key, item.tone])).toEqual([['late-1', 'need'], ['soon-2', 'watch'], ['docs', 'watch']]);
    expect(items[0]!.pill).toBe('просрочка 9 дн');
    expect(sp(items[0]!.actions[0]!.draft)).toContain('счёту № 1 на 100 000 ₽');
    expect(items[1]!.pill).toBe('через 2 дн');
  });
  it('вычисленный срок подписан источником, явный из 1С — нет (#60690)', () => {
    const items = nowItems(detail({ invoices: [
      invoice(1, { dueAt: '2026-10-01', dueSource: 'default', dueDays: 5 }),
      invoice(2, { dueAt: '2026-10-12', dueSource: 'contract', dueDays: 10 }),
    ] }), TODAY);
    expect(items[0]!.why).toContain('Срок был 01.10.2026 (по умолчанию: 5 раб. дн.)');
    expect(items[1]!.why).toContain('срок по договору: 10 раб. дн.');
    expect(dueText({ dueAt: '2026-10-01', dueSource: 'onec', dueDays: null })).toBe('01.10.2026');
    expect(dueText({ dueAt: '2026-10-01' })).toBe('01.10.2026');
  });
  it('нет счёта при известной сумме — выставить; нет контрагента — выбрать', () => {
    expect(nowItems(detail(), TODAY).map(item => item.key)).toEqual(['invoice', 'docs']);
    expect(nowItems(detail({ party: null }), TODAY).map(item => item.key)).toEqual(['party']);
  });
  it('прошёл плановый срок без факта — отметить исполнение', () => {
    expect(nowItems(detail({ workflow: { ...detail().workflow, plannedDueAt: '2026-10-07' } }), TODAY).find(item => item.key === 'plan')?.pill).toBe('план прошёл 3 дн назад');
  });
  it('закрытая сделка ничего не просит', () => {
    expect(nowItems(detail({ stageActive: false, invoices: [invoice(1, { dueAt: '2026-10-01' })] }), TODAY)).toEqual([]);
  });
});

describe('«Сформировать договор» в «Сейчас нужно»', () => {
  it('с подходящим шаблоном ведёт в «Документы»', () => {
    expect(nowItems(detail(), TODAY).find(item => item.key === 'docs')?.actions[0]?.act).toBe('docs');
  });

  it('без шаблона сотруднику не предлагается: в «Документах» его встретил бы пустой список', () => {
    const d = detail({ capabilities: { ...CAPABILITIES, templates: 0 } });
    expect(nowItems(d, TODAY).map(item => item.key)).toEqual(['invoice']);
  });

  it('без шаблона тому, кто вправе их править, предлагает добавить шаблон и ведёт в конструктор', () => {
    const d = detail({ capabilities: { ...CAPABILITIES, templates: 0, canEditTemplates: true } });
    const item = nowItems(d, TODAY).find(entry => entry.key === 'docs');
    expect(item).toMatchObject({ title: 'Добавить шаблон договора', pill: 'шаблонов нет' });
    expect(item?.actions.map(action => action.act)).toEqual(['templates']);
  });
});

describe('черновик счёта 1С', () => {
  it('не считается ни выставленным, ни долгом и не попадает в ленту', () => {
    const d = detail({ invoices: [invoice(1, { dueAt: '2026-10-01' }), invoice(2, { state: 'draft', dueAt: '2026-10-01' })] });
    const lines = invoiceLines(d, TODAY);
    expect(lines.map(line => line.inv.id)).toEqual([1]);
    expect(moneySummary(d, lines)).toMatchObject({ invoiced: 100_000, overdue: 100_000, waiting: 0 });
    expect(nowItems(d, TODAY).filter(item => item.key.startsWith('late-')).map(item => item.key)).toEqual(['late-1']);
    expect(caseFeed(d, null, clock).filter(item => item.kind === 'money').map(item => item.id)).toEqual(['i1']);
  });

  it('счёт по договору только черновиком: просит провести его в 1С, а не выставить новый', () => {
    const d = detail({ invoices: [invoice(2, { state: 'draft', number: '17' }), invoice(3, { state: 'draft', match: 'client' })] });
    expect(draftInvoices(d).map(inv => inv.id)).toEqual([2]);
    const item = nowItems(d, TODAY).find(entry => entry.key === 'invoice');
    expect(item).toMatchObject({ title: 'Провести счёт в 1С', pill: 'черновик' });
    expect(item?.why).toContain('№ 17');
  });
});

describe('caseFeed', () => {
  it('собирает события, переписку, документы и 1С по дням и без повторов', () => {
    const d = detail({
      events: [
        { id: 10, type: 'status_change', text: null, createdAt: '2026-10-02T09:00:00Z', payload: { fromKey: 'new', toKey: 'work' }, author: 'Анна', channel: null, direction: null },
        { id: 11, type: 'email', text: '<p>Счёт получили</p>', createdAt: '2026-10-03T12:30:00Z', payload: { subject: 'Re: счёт' }, author: 'Павел', channel: 'email', direction: 'in' },
        { id: 12, type: 'comment', text: 'Позвонить в пятницу', createdAt: '2026-10-03T13:00:00Z', payload: {}, author: 'Анна', channel: null, direction: null },
      ],
      invoices: [invoice(1, { issuedAt: '2026-10-03' }), invoice(2, { match: 'client', issuedAt: '2026-10-03' })],
      payments: [{ id: 5, number: '77', paidAt: '2026-10-04', amount: 50_000, currency: 'RUB', invoiceNumber: '1', invoiceId: 1 }],
    });
    const history: ContactHistory = { records: [], items: [], actions: [
      { kind: 'action', id: 11, recordId: 7, recordTitle: 'Поставка', type: 'email', text: 'Счёт получили', channel: 'email', direction: 'in', createdAt: '2026-10-03T12:30:00Z' },
      { kind: 'action', id: 20, recordId: 9, recordTitle: 'Другая', type: 'email', text: 'Добрый день', channel: 'email', direction: 'out', createdAt: '2026-10-01T08:00:00Z', subject: 'Предложение' },
      { kind: 'action', id: 21, recordId: 9, recordTitle: 'Другая', type: 'task', text: 'Задача', channel: null, direction: null, createdAt: '2026-10-01T08:00:00Z' },
    ] };
    const feed = caseFeed(d, history, clock);
    expect(feed.map(item => item.id)).toEqual(['h20', 'e10', 'i1', 'e11', 'e12', 'p5']);
    expect(feed.find(item => item.id === 'e10')!.text).toBe('Этап: Новая → В работе');
    expect(feed.find(item => item.id === 'e11')).toMatchObject({ kind: 'chat', tone: 'in', badge: '@', text: 'Счёт получили', sub: 'Re: счёт' });
    expect(feed.find(item => item.id === 'e12')).toMatchObject({ tone: 'note', sub: 'заметка для своих' });
    expect(feed.find(item => item.id === 'p5')).toMatchObject({ kind: 'money', sub: 'п/п № 77' });
    expect(sp(feed.find(item => item.id === 'p5')!.text)).toBe('Поступила оплата 50 000 ₽ по счёту № 1');
    expect(feed.find(item => item.id === 'e12')!.table).toBeUndefined();
  });

  // GitLab #127: письмо из окна дела теперь пишется в ленту дела; из переписки
  // клиента оно же приходит строкой ящика (id = −номер письма) — второй раз не показываем.
  it('письмо из окна дела — в ленте один раз', () => {
    const d = detail({ events: [
      { id: 40, type: 'email', text: 'Направляем договор', createdAt: '2026-10-19T15:00:26Z', payload: { messageId: 4543, subject: 'Договор № 120/26' },
        author: null, channel: 'email', direction: 'out' },
    ] });
    const history: ContactHistory = { records: [], items: [], actions: [
      { kind: 'action', id: -4543, recordId: 60846, recordTitle: 'QA', type: 'email', text: 'Направляем договор', channel: 'email', direction: 'out',
        createdAt: '2026-10-19T15:00:39Z', messageId: 4543, subject: 'Договор № 120/26' },
      { kind: 'action', id: -4544, recordId: 60846, recordTitle: 'QA', type: 'email', text: 'Другое письмо', channel: 'email', direction: 'out',
        createdAt: '2026-10-19T15:01:39Z', messageId: 4544 },
    ] };
    const feed = caseFeed(d, history, clock);
    expect(feed.map(item => item.id)).toEqual(['e40', 'h-4544']);
    expect(feed[0]).toMatchObject({ kind: 'chat', tone: 'out', sub: 'Договор № 120/26' });
  });

  it('переносы строк из Windows (\\r\\n) режутся на абзацы так же, как обычные', () => {
    const d = detail({ events: [{ id: 31, type: 'comment', text: 'Первая\r\n\r\nВторая\r\nтретья', createdAt: '2026-10-03T13:00:00Z', payload: {}, author: 'Анна', channel: null, direction: null }] });
    expect(caseFeed(d, null, clock)[0]?.text).toBe('Первая\n\nВторая\nтретья');
  });

  it('счёт, вставленный в заметку из письма, приходит таблицей', () => {
    const text = '№\n\n   Наименование\n\n   Кол-во\n\n   Сумма\n\n  \n\n  \n   1\n\n   Лицензия\n\n   1\n\n   3 700,00\n\n  \n\n  \n   Итого:\n\n   3 700,00\n';
    const d = detail({ events: [{ id: 30, type: 'comment', text, createdAt: '2026-10-03T13:00:00Z', payload: {}, author: 'Анна', channel: null, direction: null }] });
    expect(caseFeed(d, null, clock)[0]?.table?.rows).toEqual([['№', 'Наименование', 'Кол-во', 'Сумма'], ['1', 'Лицензия', '1', '3 700,00'], ['Итого:', '3 700,00']]);
  });
});

/*
 * Правило владельца (12.10.2026): без года и даты — только то, что сегодня.
 * «От 12.12» через полгода не читается: какой декабрь — этот или прошлый?
 */
describe('dayLabel', () => {
  it('сегодня — без года; любой другой день — с годом, и текущим тоже', () => {
    expect(dayLabel('2026-10-10', TODAY)).toBe('сегодня, 10 октября');
    expect(dayLabel('2026-10-09', TODAY)).toBe('вчера, 9 октября 2026');
    expect(dayLabel('2026-10-02', TODAY)).toBe('пятница, 2 октября 2026');
    expect(dayLabel('2025-12-31', TODAY)).toBe('среда, 31 декабря 2025');
  });
});

describe('dm — дата документа', () => {
  it('всегда с годом', () => {
    expect(dm('2025-12-12')).toBe('12.12.2025');
    expect(dm('2026-05-12T10:00:00Z')).toBe('12.05.2026');
    expect(dm(null)).toBe('—');
  });
});

describe('feedTime — время сообщения в ленте', () => {
  it('сегодня — только время, иначе дата с годом и время', () => {
    expect(feedTime('2026-10-10', '14:32', TODAY)).toBe('14:32');
    expect(feedTime('2026-10-09', '14:32', TODAY)).toBe('09.10.2026 14:32');
    expect(feedTime('2025-12-12', '09:05', TODAY)).toBe('12.12.2025 09:05');
    expect(feedTime('2025-12-12', null, TODAY)).toBe('12.12.2025');
  });
});

describe('«Сейчас нужно»: сверка экземпляра клиента', () => {
  const doc = { id: 1, name: 'Договор.docx', format: 'docx', createdAt: '2026-10-10T10:00:00Z', attachmentId: 5, sha256: null, workflowRevision: 1, isCurrent: true };
  const compared = (createdAt: string, verdict: string) =>
    ({ id: 9, type: 'system', text: null, createdAt, author: null, channel: null, direction: null,
      payload: { kind: 'document_compared', verdict, summary: 'Изменена сумма.' } });
  const item = (patch: Partial<WorkflowCaseDetail>) => nowItems(detail({ ...patch }), TODAY).find(entry => entry.key === 'compare');

  it('договор сформирован, сверки после него нет — предлагаем сверить', () => {
    expect(item({ documents: [doc] })).toMatchObject({ title: 'Сверить экземпляр клиента', tone: 'watch' });
    expect(item({ documents: [doc], events: [compared('2026-10-09T00:00:00Z', 'match')] })?.title).toBe('Сверить экземпляр клиента');
  });
  it('сверка совпала — пункта нет; нашла отличия — разобрать правки', () => {
    expect(item({ documents: [doc], events: [compared('2026-10-11T00:00:00Z', 'match')] })).toBeUndefined();
    expect(item({ documents: [doc], events: [compared('2026-10-11T00:00:00Z', 'differs')] }))
      .toMatchObject({ title: 'Экземпляр клиента отличается', tone: 'need' });
  });
  it('без права правки и без документов — молчим', () => {
    expect(item({ documents: [] })).toBeUndefined();
    expect(item({ documents: [doc], capabilities: { ...CAPABILITIES, canEdit: false } })).toBeUndefined();
  });
});

describe('#565 · поступление без доступного счёта в ленте', () => {
  it('показывает сумму оплаты без номера счёта, когда invoiceNumber и invoiceId пустые', () => {
    const feed = caseFeed(detail({
      payments: [{ id: 10, number: '42', paidAt: '2026-10-09', amount: 3000, currency: 'RUB', invoiceNumber: null, invoiceId: null }],
    }), null, { time: () => '10:00', day: () => '2026-10-09' });
    const entry = feed.find(item => item.id === 'p10')!;
    expect(entry.text.replace(/\u00A0/g, ' ')).toBe('Поступила оплата 3 000 ₽');
    expect(entry.text).not.toContain('по счёту');
    expect(entry.sub).toBe('п/п № 42');
  });
});
