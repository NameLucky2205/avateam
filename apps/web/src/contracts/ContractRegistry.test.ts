// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, type App } from 'vue';
import { HISTORICAL_STATUS, type ContractRegisterPage, type ContractRegisterRow } from '@avateam/shared';

const mocks = vi.hoisted(() => ({ list: vi.fn(), download: vi.fn() }));
vi.mock('./contracts-api', async (original) => ({ ...(await original<typeof import('./contracts-api')>()), contractsApi: mocks }));
vi.mock('../documents/api', () => ({ downloadAttachment: mocks.download }));
vi.mock('../auth', async () => { const { ref } = await import('vue'); return { currentUser: ref({ id: 7, role: 'owner' }) }; });
vi.mock('./ContractCreateDialog.vue', () => ({ default: { render: () => null } }));
vi.mock('@/components/ui/select', () => {
  const Select = defineComponent({
    props: { modelValue: String, name: String },
    emits: ['update:modelValue'],
    setup(props, { emit, slots }) {
      return () => h('select', {
        name: props.name,
        value: props.modelValue,
        onChange: (e: Event) => emit('update:modelValue', (e.target as HTMLSelectElement).value),
      }, slots.default?.());
    },
  });
  const SelectTrigger = defineComponent({ render: () => null });
  const SelectValue = defineComponent({ render: () => null });
  const SelectContent = defineComponent({ setup: (_p, { slots }) => () => slots.default?.() });
  const SelectItem = defineComponent({
    props: { value: String },
    setup(props, { slots }) { return () => h('option', { value: props.value }, slots.default?.()); },
  });
  return { Select, SelectTrigger, SelectValue, SelectContent, SelectItem };
});
import ContractRegistry from './ContractRegistry.vue';

let app: App | undefined;
let host: HTMLDivElement;
const opened = vi.fn();
const row = (patch: Partial<ContractRegisterRow> = {}): ContractRegisterRow => ({
  id: 1, kind: 'partner', kindLabel: 'Партнёрский договор', number: '02/07-26/РФ', docDate: '2026-07-03', recordId: 900,
  title: 'Партнёрский договор — ООО «Ромашка»', party: { id: 50, title: 'ООО «Ромашка»', inn: '7707083893' }, deal: { id: 12, title: 'Сделка с Ромашкой' },
  statusKey: 'draft', statusName: 'Черновик', statusColor: '#123456', historical: false, attachmentId: 77, template: { templateId: 5, versionId: 31, version: 2, sha256: 'ab12cd34'.repeat(8), edition: 1, documentSha256: 'ff'.repeat(32), generatedAt: '2026-07-03T09:00:00.000Z' },
  templateHistory: [], createdAt: '2026-07-03T00:00:00.000Z', ...patch,
});
const historical = (): ContractRegisterRow => row({ id: 2, number: '01', docDate: '2026-06-10', recordId: null, title: null,
  party: { id: null, title: 'ООО «Архив»', inn: '5001007322' }, deal: null, statusKey: 'historical', statusName: HISTORICAL_STATUS.name,
  statusColor: null, historical: true, attachmentId: null, template: null, templateHistory: [] });
const page = (rows: ContractRegisterRow[], total = rows.length): ContractRegisterPage => ({ rows, total,
  statuses: [{ key: 'draft', name: 'Черновик' }, { key: 'signed', name: 'Подписан' }, HISTORICAL_STATUS] });

async function flush() { for (let i = 0; i < 10; i++) await Promise.resolve(); await nextTick(); }
async function mount() {
  host = document.createElement('div'); document.body.append(host);
  app = createApp({ render: () => h(ContractRegistry, { onOpenRecord: opened }) }); app.mount(host); await flush();
}
async function choose(name: string, value: string) {
  const select = host.querySelector<HTMLSelectElement>(`select[name="${name}"]`)!;
  select.value = value; select.dispatchEvent(new Event('change', { bubbles: true })); await flush();
}
const button = (text: string) => [...host.querySelectorAll('button')].find((item) => item.textContent?.includes(text));

beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); });
afterEach(() => { app?.unmount(); host?.remove(); app = undefined; vi.useRealTimers(); });

describe('реестр договоров', () => {
  it('отличает удалённую карточку от архивной и сбрасывает ошибку старой выдачи', async () => {
    mocks.list.mockResolvedValue(page([row(), historical(), row({ id: 3, recordId: null, attachmentId: null,
      statusKey: 'deleted', statusName: 'Карточка удалена' })]));
    await mount();
    const removed = host.querySelectorAll('tbody tr')[2]!;
    expect(removed.hasAttribute('data-historical')).toBe(false);
    expect(removed.textContent).toContain('Карточка удалена');
    expect(removed.textContent).not.toContain('Подписан');
    mocks.download.mockRejectedValueOnce(new Error('Ошибка теста'));
    host.querySelector<HTMLButtonElement>('button[aria-label^="Скачать"]')!.click();
    await flush();
    expect(host.textContent).toContain('Файл не скачался');
    mocks.list.mockResolvedValue(page([historical()]));
    await choose('status', 'historical');
    expect(host.textContent).not.toContain('Файл не скачался');
  });
  it('вид, статус и поиск уходят в запрос; поиск — после паузы, а не на каждую букву', async () => {
    mocks.list.mockResolvedValue(page([row(), historical()]));
    await mount();
    expect(mocks.list.mock.calls[0]![0]).toEqual({ kind: null, status: null, q: '', limit: 50, offset: 0 });
    expect([...host.querySelectorAll('select[name="status"] option')].map((item) => item.textContent)).toEqual(['Все', 'Черновик', 'Подписан', HISTORICAL_STATUS.name]);
    await choose('kind', 'nda');
    expect(mocks.list.mock.calls[1]![0]).toMatchObject({ kind: 'nda', status: null });
    await choose('status', 'historical');
    expect(mocks.list.mock.calls[2]![0]).toMatchObject({ kind: 'nda', status: 'historical' });
    const search = host.querySelector<HTMLInputElement>('input[name="q"]')!;
    search.value = 'Ромашка'; search.dispatchEvent(new Event('input', { bubbles: true })); await nextTick();
    await vi.advanceTimersByTimeAsync(299); expect(mocks.list).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1); await flush();
    expect(mocks.list.mock.calls[3]![0]).toMatchObject({ kind: 'nda', status: 'historical', q: 'Ромашка', offset: 0 });
  });

  it('строка с карточкой открывает договор, архивная — без ссылки и с подписью «внесён из архива»', async () => {
    mocks.list.mockResolvedValue(page([row(), historical()]));
    await mount();
    const [live, archived] = [...host.querySelectorAll('tbody tr')] as HTMLElement[];
    expect(live!.textContent).toContain('02/07-26/РФ'); expect(live!.textContent).toContain('03.07.2026');
    expect(live!.textContent).toContain('ИНН 7707083893'); expect(live!.textContent).toContain('Сделка с Ромашкой'); expect(live!.textContent).toContain('Черновик');
    live!.querySelector<HTMLButtonElement>('button[aria-label^="Открыть договор"]')!.click();
    expect(opened).toHaveBeenLastCalledWith(900);
    expect(archived!.hasAttribute('data-historical')).toBe(true);
    expect(archived!.textContent).toContain('Подписан (внесён из архива)');
    expect(archived!.querySelector('button')).toBeNull();
    opened.mockClear(); archived!.click();
    expect(opened).not.toHaveBeenCalled();
    live!.querySelector<HTMLButtonElement>('button[aria-label^="Скачать"]')!.click(); await flush();
    expect(mocks.download).toHaveBeenCalledWith(77, 'Партнёрский договор № 02-07-26-РФ.docx');
    expect(opened).not.toHaveBeenCalled();
  });

  it('колонка «Шаблон»: версия, редакция и начало sha256; в подсказке — вся история; у архивной строки прочерк', async () => {
    const v1 = { templateId: 5, versionId: 30, version: 1, sha256: '11'.repeat(32), edition: 1, documentSha256: null, generatedAt: '2026-07-03T09:00:00.000Z' };
    const v2 = { ...v1, versionId: 31, version: 2, sha256: 'ab12cd34'.repeat(8), edition: 2, generatedAt: '2026-08-01T09:00:00.000Z' };
    mocks.list.mockResolvedValue(page([row({ template: v2, templateHistory: [v1, v2] }), historical()]));
    await mount();
    expect([...host.querySelectorAll('thead th')].map((th) => th.textContent)).toContain('Шаблон');
    const [live, archived] = [...host.querySelectorAll('tbody tr')] as HTMLElement[];
    const cell = live!.querySelector<HTMLElement>('[data-test="template"]')!;
    expect(cell.textContent).toContain('v2 · ред. 2'); expect(cell.textContent).toContain('ab12cd34');
    const title = cell.querySelector('span')!.getAttribute('title')!;
    expect(title).toContain(`ред. 1: шаблон v1, sha256 ${v1.sha256}`); expect(title).toContain(`ред. 2: шаблон v2, sha256 ${v2.sha256}`);
    expect(archived!.querySelector('[data-test="template"]')!.textContent?.trim()).toBe('—');
  });

  it('ошибка загрузки показана и не выдаётся за пустой реестр; «Повторить» перечитывает', async () => {
    mocks.list.mockRejectedValueOnce(new Error('Недостаточно прав')).mockResolvedValueOnce(page([]));
    await mount();
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('Реестр не загрузился: Недостаточно прав');
    expect(host.querySelector('[data-test="empty"]')).toBeNull();
    expect(host.textContent).not.toContain('пока нет договоров');
    button('Повторить')!.click(); await flush();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector('[data-test="empty"]')!.textContent).toContain('В реестре пока нет договоров');
  });

  it('«Показать ещё» дозагружает следующую страницу с нужного места', async () => {
    mocks.list.mockResolvedValueOnce(page([row()], 2)).mockResolvedValueOnce(page([historical()], 2));
    await mount();
    expect(host.textContent).toContain('Показано 1 из 2');
    button('Показать ещё')!.click(); await flush();
    expect(mocks.list.mock.calls[1]![0]).toMatchObject({ offset: 1, limit: 50 });
    expect(host.querySelectorAll('tbody tr')).toHaveLength(2);
    expect(button('Показать ещё')).toBeUndefined();
  });
});
