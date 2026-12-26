// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import type { FunnelStage, RecordSearchInput } from './api';
import KanbanView from './KanbanView.vue';

const mocks = vi.hoisted(() => ({ req: vi.fn(), info: vi.fn(), error: vi.fn() }));
vi.mock('./http', async (original) => ({ ...await original<typeof import('./http')>(), req: mocks.req }));
vi.mock('./auth', () => ({ currentUser: { value: { id: 8 } }, authHeader: vi.fn() }));
vi.mock('@/components/ui/sonner', () => ({ toast: { info: mocks.info, error: mocks.error } }));
vi.mock('./records/RecordDetailSheet.vue', () => ({
  default: (p: { open: boolean; 'record-id': number }) => p.open ? 'Карточка ' + p['record-id'] : null,
}));

const statuses = [
  { key: 'lost', name: 'Подписано', active: true, outcome: 'won', position: 0 },
  { key: 'failure', name: 'Отказ', active: true, outcome: 'lost', position: 1 },
  { key: 'archive', name: 'Закрыто', active: false, position: 2 },
  { key: 'new', name: 'Переговоры', active: true, position: 3 },
];
const card = {
  id: 45, title: 'Пилот', statusKey: 'new', dueAt: '2027-02-19T12:00:00Z', counterpartyName: 'Клиент',
  data: { amount: 150, next_action: 'Обсудить сроки', probability: 50 },
  assignees: [{ name: 'Ирина', role: 'assignee' }, { name: 'Сергей', role: 'auditor' }],
};
function totals(patch: Partial<FunnelStage> = {}) {
  const byStatus = statuses.map((s) => ({
    ...s, statusName: s.name, statusKey: s.key, sum: 900, count: 20,
    withAmount: 14, forecast: 240, withoutProbability: 5, ...(s.key === 'new' ? patch : {}),
  }));
  return {
    byStatus, total: { sum: 3600, count: 80 }, withAmount: 56, pipelineSum: 900,
    avg: 64, conversion: 0.5, wonSum: 900, lostSum: 900,
  };
}
const teamId = ref(12);
const filter = ref({ statusKey: 'new' });
const aggregate = vi.fn();
const fresh = vi.fn();
const search = vi.fn();
const transitionsApi = vi.fn();
let fields: string[];
let app: App;
let host: HTMLDivElement;
async function flush() {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
}
function requests(path: string) {
  return mocks.req.mock.calls.filter(([url]) => url === path).map(([, init]) => init);
}
function column(key: string) {
  return host.querySelector<HTMLElement>('[data-stage="' + key + '"]')!;
}
async function dragTo(key: string) {
  column('new').querySelector('article')!.dispatchEvent(new Event('dragstart'));
  column(key).dispatchEvent(new Event('drop', { cancelable: true }));
  await flush();
}
async function mount(objectTypeKey = 'deal') {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ render: () => h(KanbanView, { objectTypeKey, teamId: teamId.value, filter: filter.value }) });
  app.mount(host);
  await flush();
}
beforeEach(() => {
  vi.resetAllMocks();
  teamId.value = 12;
  filter.value = { statusKey: 'new' };
  fields = ['amount', 'probability', 'next_action', 'loss_reason'];
  search.mockResolvedValue({ data: [card], meta: { total: 1 } });
  aggregate.mockResolvedValue(totals());
  fresh.mockResolvedValue({ ...card, objectTypeKey: 'deal', rights: { edit: true, changeStatus: true } });
  transitionsApi.mockResolvedValue({ hasGraph: false, transitions: [] });
  mocks.req.mockImplementation(async (url: string, init?: RequestInit) => {
    if (/^\/api\/object-types\/[^/]+\/transitions$/.test(url)) return transitionsApi(url);
    if (url.startsWith('/api/object-types/')) return {
      key: url.split('/').pop(), name: 'Канбан', fields: fields.map((key) => ({ key, name: key })), statuses,
    };
    if (url === '/api/records/search') return search(JSON.parse(String(init?.body)));
    if (url === '/api/records/funnel') return aggregate();
    if (url.startsWith('/api/records/funnel?')) return totals();
    if (url === '/api/records/counts') return { counts: { new: 2505 } };
    if (url === '/api/records/45') return fresh();
    if (url === '/api/records/45/status') return card;
    throw new Error('Неожиданный запрос ' + url);
  });
});
afterEach(() => { app.unmount(); host.remove(); });

describe('Воронка на доске сделок', () => {
  it('передаёт в POST тот же фильтр с командой и показывает итог за пределами лимита карточек', async () => {
    search.mockImplementation((q: RecordSearchInput) => ({ data: q.page === 1 ? [card] : [], meta: { total: 2505 } }));
    await mount();
    const [post] = requests('/api/records/funnel');
    expect(post.method).toBe('POST');
    const body = JSON.parse(post.body);
    expect(body.objectTypeKey).toBe('deal');
    expect(body.filter).toEqual(search.mock.calls[0]![0].filter);
    expect(JSON.stringify(body.filter)).toContain('"field":"teamId"');
    expect(JSON.stringify(body.filter)).toContain('"value":12');
    expect(JSON.stringify(body.filter)).toContain('"value":"new"');
    expect(host.textContent).toContain('из 2505');
    const header = column('new').querySelector('header')!.textContent;
    expect(header).toContain('Σ 900 ₽');
    expect(header).toContain('Прогноз 240 ₽');
    expect(header).toContain('Без вероятности 5');
    expect(header).not.toContain('150 ₽');
  });

  it('учитывает флаг активности воронки, даже если метамодель ещё показывает рабочую стадию', async () => {
    aggregate.mockResolvedValue(totals({ active: false }));
    await mount();
    expect(column('new').textContent).not.toContain('Прогноз');
    expect(column('new').querySelector('form')).toBeNull();
  });

  it('показывает прочерк при суммах только в закрытых сделках, сохраняет настоящий ноль', async () => {
    aggregate.mockResolvedValueOnce({ ...totals({ withAmount: 0, sum: 0 }), pipelineSum: 0 });
    await mount();
    const text = () => host.textContent?.replace(/\s+/g, ' ');
    expect(text()).toMatch(/Пайплайн\s*—/);
    aggregate.mockResolvedValueOnce({ ...totals({ withAmount: 1, sum: 0 }), pipelineSum: 0 });
    teamId.value++;
    await flush();
    expect(text()).toMatch(/Пайплайн\s*0 ₽/);
  });

  it('помещает закрытые стадии в конец и убирает из них прогноз и создание', async () => {
    await mount();
    expect([...host.querySelectorAll<HTMLElement>('[data-stage]')].map((e) => e.dataset.stage))
      .toEqual(['new', 'lost', 'failure', 'archive']);
    expect([...host.querySelectorAll<HTMLElement>('[data-summary-stage]')].map((e) => e.dataset.summaryStage))
      .toEqual(['new', 'lost', 'failure', 'archive']);
    for (const key of ['lost', 'failure', 'archive']) {
      expect(column(key).textContent).not.toContain('Прогноз');
      expect(column(key).querySelector('form')).toBeNull();
    }
    expect(column('lost').textContent).toContain('выиграно');
    expect(column('failure').textContent).toContain('проиграно');
  });

  it('различает нулевую и неизвестную вероятность, не раскрывает скрытую', async () => {
    aggregate.mockResolvedValueOnce(totals({ forecast: 0 })).mockResolvedValueOnce(totals({ forecast: null }));
    await mount();
    expect(column('new').textContent).toContain('Прогноз 0 ₽');
    teamId.value++;
    await flush();
    expect(column('new').textContent).toContain('Прогноз —');
    fields = ['amount'];
    teamId.value++;
    await flush();
    expect(host.textContent).not.toContain('Прогноз');
    expect(host.textContent).not.toContain('Без вероятности');
    expect(host.textContent).not.toContain('Обсудить сроки');
    expect(host.textContent).not.toContain('Следующее действие');
    expect(column('new').querySelector('form')).toBeNull();
  });

  it('не показывает деньги на пустой выборке и не подменяет отсутствующий прогноз прочерком', async () => {
    search.mockResolvedValue({ data: [], meta: { total: 0 } });
    aggregate.mockResolvedValueOnce({ ...totals(), byStatus: [], total: { sum: 0, count: 0 }, withAmount: 0 });
    await mount();
    expect(host.textContent).not.toContain('₽');
    expect(host.textContent).not.toContain('Прогноз');
    aggregate.mockResolvedValueOnce(totals({ forecast: undefined, withoutProbability: undefined }));
    teamId.value++;
    await flush();
    expect(column('new').textContent).toContain('Σ 900 ₽');
    expect(column('new').textContent).not.toContain('Прогноз');
  });

  it('скрывает суммы и зависимые показатели при отсутствии поля amount', async () => {
    fields = ['probability', 'next_action'];
    await mount();
    expect(host.textContent).not.toContain('₽');
    expect(host.textContent).not.toContain('Прогноз');
    expect(host.textContent).not.toContain('Пайплайн');
  });

  it('не оставляет старые суммы при смене фильтра и сбое, не подменяет итог суммой карточек', async () => {
    await mount();
    expect(host.textContent).toContain('Σ 900 ₽');
    let finish!: (value: unknown) => void;
    aggregate.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    filter.value.statusKey = 'work';
    await flush();
    expect(host.textContent).not.toContain('900 ₽');
    aggregate.mockRejectedValueOnce(new Error('Ошибка воронки'));
    teamId.value++;
    await flush();
    finish(totals({ sum: 123 }));
    await flush();
    expect(host.textContent).toContain('Итоги сделок недоступны');
    expect(host.textContent).not.toContain('Σ');
    expect(host.textContent).not.toContain('Прогноз');
    expect(host.textContent).toContain('Пилот');
  });

  it('оставляет прежнюю воронку и расчёт колонки для договоров', async () => {
    await mount('contract');
    expect(aggregate).not.toHaveBeenCalled();
    expect(column('new').textContent).toContain('Σ 150 ₽');
    expect(host.textContent).not.toContain('Обсудить сроки');
  });
});

describe('Карточки сделок', () => {
  it('показывает исполнителя, контрагента, срок и доступное следующее действие', async () => {
    search.mockResolvedValue({ data: [card, { ...card, id: 46, data: {} }], meta: { total: 2 } });
    await mount();
    const articles = column('new').querySelectorAll('article');
    for (const text of ['Ирина', 'Клиент', '19.02', 'Обсудить сроки']) expect(articles[0]!.textContent).toContain(text);
    expect(articles[0]!.textContent).not.toContain('Сергей');
    expect(articles[1]!.textContent).toContain('Следующее действие не указано');
  });

  it('открывает компактный диалог причины проигрыша перед переносом в проигрыш', async () => {
    await mount();
    await dragTo('failure');
    expect(host.textContent).not.toContain('Карточка 45');
    const dialog = document.querySelector<HTMLFormElement>('[data-test="loss-reason-dialog"]')!;
    expect(dialog).not.toBeNull();
    expect(requests('/api/records/45/status')).toHaveLength(0);

    const input = document.querySelector<HTMLTextAreaElement>('[data-test="loss-reason-input"]')!;
    input.value = 'Выбрали конкурента';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();
    dialog.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();

    expect(requests('/api/records/45').filter((r) => r?.method === 'PATCH')).toHaveLength(1);
    expect(requests('/api/records/45/status')).toHaveLength(1);
  });

  it('не предлагает менять причину только для чтения', async () => {
    fresh.mockResolvedValue({ ...card, objectTypeKey: 'deal', rights: { edit: true, changeStatus: true }, readOnlyFieldKeys: ['loss_reason'] });
    await mount();
    await dragTo('failure');
    expect(host.textContent).not.toContain('Карточка 45');
    expect(mocks.error).toHaveBeenCalledOnce();
    expect(requests('/api/records/45/status')).toHaveLength(0);
  });

  it('явный исход победы приоритетнее ключа lost, причина не требуется', async () => {
    await mount();
    await dragTo('lost');
    expect(fresh).not.toHaveBeenCalled();
    expect(requests('/api/records/45/status')).toHaveLength(1);
  });

  it('с заполненной причиной переводит в проигрыш без повторного ввода', async () => {
    search.mockResolvedValue({ data: [{ ...card, data: { loss_reason: 'Выбрали другое предложение' } }], meta: { total: 1 } });
    await mount();
    await dragTo('failure');
    expect(fresh).not.toHaveBeenCalled();
    expect(requests('/api/records/45/status')).toHaveLength(1);
    expect(host.textContent).not.toContain('Выбрали другое предложение');
  });

  it('при скрытой причине отправляет только статус', async () => {
    fields = ['next_action'];
    await mount();
    await dragTo('failure');
    await dragTo('lost');
    expect(fresh).not.toHaveBeenCalled();
    expect(requests('/api/records/45/status').map((r) => JSON.parse(r.body))).toEqual([
      { statusKey: 'failure' }, { statusKey: 'lost' },
    ]);
  });

  it('C6-P2-04: переносит длинные неразрывные hex-хеши в заголовке карточки без выхода за границы', async () => {
    const hexTitle = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
    search.mockResolvedValue({ data: [{ ...card, id: 5840, title: hexTitle }], meta: { total: 1 } });
    await mount('ticket');
    const article = column('new').querySelector('article')!;
    expect(article.className).toContain('shrink-0');
    expect(article.className).toContain('overflow-hidden');
    expect(article.className).toContain('break-words');
    expect(article.className).toContain('[overflow-wrap:anywhere]');
    const titleBox = article.querySelector('div')!;
    expect(titleBox.textContent).toContain(hexTitle);
    expect(titleBox.className).toContain('break-words');
    expect(titleBox.className).toContain('[overflow-wrap:anywhere]');
    expect(titleBox.className).toContain('overflow-hidden');
  });
});

describe('Граф переходов статусов на канбан-доске (#244)', () => {
  it('при перетаскивании затемняет недоступные колонки и блокирует drop с русским тостом', async () => {
    transitionsApi.mockResolvedValue({
      hasGraph: true,
      transitions: [
        { id: 1, fromStatusKey: 'new', toStatusKey: 'lost', requireComment: false, allowedRoles: null, allowed: true },
        { id: 2, fromStatusKey: 'new', toStatusKey: 'failure', requireComment: false, allowedRoles: ['owner'], allowed: false },
      ],
    });
    await mount('contract');

    // Начинаем перетаскивание карточки из «Переговоры» (new).
    column('new').querySelector('article')!.dispatchEvent(new Event('dragstart'));
    await nextTick();

    // Разрешённая колонка «Подписано» (lost) не затемнена.
    expect(column('lost').dataset.transitionDisallowed).toBeUndefined();
    expect(column('lost').querySelector('[data-test="kanban-transition-disallowed"]')).toBeNull();

    // Недоступные колонки «Закрыто» (archive) и «Отказ» (failure — закрыта по роли) затемнены и помечены.
    expect(column('archive').dataset.transitionDisallowed).toBe('true');
    expect(column('archive').className).toContain('opacity-40');
    expect(column('archive').querySelector('[data-test="kanban-transition-disallowed"]')?.textContent).toContain('Переход недоступен');
    expect(column('failure').dataset.transitionDisallowed).toBe('true');

    // Попытка сбросить карточку в «Закрыто» блокируется без запроса к серверу.
    column('archive').dispatchEvent(new Event('drop', { cancelable: true }));
    await flush();
    expect(requests('/api/records/45/status')).toHaveLength(0);
    expect(mocks.error).toHaveBeenCalledWith('Переход из «Переговоры» в «Закрыто» запрещён правилами процесса');

    // Попытка сбросить в ролево-ограниченную колонку даёт подсказку про роль.
    mocks.error.mockClear();
    await dragTo('failure');
    expect(requests('/api/records/45/status')).toHaveLength(0);
    expect(mocks.error).toHaveBeenCalledWith('Переход из «Переговоры» в «Отказ» недоступен вашей роли');

    // Разрешённый переход проходит и отправляет POST /api/records/45/status.
    await dragTo('lost');
    expect(requests('/api/records/45/status')).toHaveLength(1);
    expect(JSON.parse(String(requests('/api/records/45/status')[0]?.body))).toEqual({ statusKey: 'lost' });
  });
});
