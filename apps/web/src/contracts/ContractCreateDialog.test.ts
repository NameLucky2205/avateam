// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App, type Slots } from 'vue';
import { CONTRACT_STUB_WARNING, partyStatePolicy, PARTY_STATE_LABELS, type ContractCreateResult, type ContractPartyLookup, type PartyStateCode } from '@avateam/shared';

const mocks = vi.hoisted(() => ({ form: vi.fn(), party: vi.fn(), bank: vi.fn(), create: vi.fn(), list: vi.fn(), download: vi.fn() }));
vi.mock('./contracts-api', async (original) => ({ ...(await original<typeof import('./contracts-api')>()), contractsApi: mocks }));
vi.mock('../documents/api', () => ({ downloadAttachment: mocks.download }));
vi.mock('@/components/ui/dialog', async () => {
  const { h } = await import('vue');
  const pass = { setup: (_props: unknown, { slots }: { slots: Slots }) => () => h('div', {}, slots.default?.()) };
  return { Dialog: pass, DialogContent: pass, DialogDescription: pass, DialogFooter: pass, DialogHeader: pass, DialogTitle: pass };
});
vi.mock('@/components/ActionHelp.vue', () => ({ default: { render: () => null } }));
vi.mock('@/components/ui/select', async () => {
  const { defineComponent, h } = await import('vue');
  const Select = defineComponent({
    props: { modelValue: String, name: String, disabled: Boolean },
    emits: ['update:modelValue'],
    setup(props, { emit, slots }) {
      return () => h('select', {
        name: props.name,
        disabled: props.disabled,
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
import ContractCreateDialog from './ContractCreateDialog.vue';

const INN = '7707083893';
let app: App | undefined;
let host: HTMLDivElement;
const created = vi.fn();

const party = (state: PartyStateCode, patch: Partial<ContractPartyLookup> = {}): ContractPartyLookup => ({
  shortName: 'ООО «Ромашка»', fullName: 'Общество с ограниченной ответственностью «Ромашка»', inn: INN, kpp: '770701001',
  ogrn: '1027700132195', address: 'г. Москва, ул. Вавилова, 19', ceoName: 'Иванов Иван Иванович', ceoPost: 'Генеральный директор',
  signerSuggestion: 'Генерального директора Иванова Ивана Ивановича, действующего на основании Устава',
  kind: 'legal', branch: 'main', state, stateLabel: PARTY_STATE_LABELS[state], active: state === 'ACTIVE', policy: partyStatePolicy(state), ...patch,
});
const result = (): ContractCreateResult => ({
  contract: { id: 900, title: 'Партнёрский договор — ООО «Ромашка»', number: '03/01-30/РФ', kind: 'partner', statusName: 'Черновик' },
  counterparty: { id: 50, title: 'ООО «Ромашка»', created: true },
  document: { documentId: 1, attachmentId: 77, filename: 'Партнёрский договор.docx', downloadUrl: '/api/attachments/77/download',
    template: { templateId: 5, versionId: 31, version: 2, sha256: 'ab12cd34'.repeat(8), edition: 1, documentSha256: 'ff'.repeat(32), generatedAt: '2026-07-03T09:00:00.000Z' } },
  missing: [], warnings: ['Банковские реквизиты контрагента не заполнены'],
  party: { state: 'ACTIVE', stateLabel: 'Действующая', active: true, verified: true },
});

async function flush() { for (let i = 0; i < 10; i++) await Promise.resolve(); await nextTick(); }
async function mount(props: Record<string, unknown> = {}) {
  host = document.createElement('div'); document.body.append(host);
  app = createApp({ render: () => h(ContractCreateDialog, { open: true, onCreated: created, ...props }) });
  app.mount(host); await flush();
}
const field = (name: string) => host.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
async function type(name: string, value: string, wait = 0) {
  const input = field(name); input.value = value; input.dispatchEvent(new Event('input', { bubbles: true }));
  await nextTick(); await vi.advanceTimersByTimeAsync(wait); await flush();
}
async function check(name: string) {
  const input = field(name); input.checked = true; input.dispatchEvent(new Event('change', { bubbles: true })); await flush();
}
const createButton = () => host.querySelector<HTMLButtonElement>('[data-test="create"]')!;
async function submit() { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); await flush(); }

beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date(2030, 0, 15, 12)); vi.clearAllMocks();
  mocks.form.mockResolvedValue({ dadata: true, canCreate: true, kinds: [
    { key: 'partner', label: 'Партнёрский договор', nextNumber: '03/01-30/РФ', stub: false },
    { key: 'nda', label: 'NDA', nextNumber: '01-01/2030', stub: false },
  ] });
  mocks.create.mockResolvedValue(result());
});
afterEach(() => { app?.unmount(); host?.remove(); app = undefined; vi.useRealTimers(); });

describe('создание типового договора по ИНН', () => {
  it('действующая организация: карточка и подписант заполняются из ЕГРЮЛ, «Создать» шлёт вид, ИНН, дату и подписанта', async () => {
    mocks.party.mockResolvedValue([party('ACTIVE')]);
    await mount();
    expect(host.textContent).toContain('будет присвоен № 03/01-30/РФ');
    expect(createButton().disabled).toBe(true);
    await type('inn', INN, 400);
    expect(mocks.party.mock.calls[0]!.slice(0, 2)).toEqual([INN, null]);
    const card = host.querySelector('[data-test="party-card"]')!.textContent!;
    for (const text of ['ООО «Ромашка»', 'Общество с ограниченной ответственностью «Ромашка»', '770701001', '1027700132195', 'ул. Вавилова', 'Иванов Иван Иванович', 'Действующая']) {
      expect(card).toContain(text);
    }
    expect(host.querySelector('[data-test="party-warning"]')).toBeNull();
    expect(field('signer').value).toBe('Генерального директора Иванова Ивана Ивановича, действующего на основании Устава');
    expect(field('docDate').value).toBe('2030-01-15');
    expect(createButton().disabled).toBe(false);
    await submit();
    expect(mocks.create).toHaveBeenCalledWith({ kind: 'partner', inn: INN, docDate: '2030-01-15',
      signer: 'Генерального директора Иванова Ивана Ивановича, действующего на основании Устава' });
    expect(created).toHaveBeenCalledWith(expect.objectContaining({ contract: expect.objectContaining({ id: 900 }) }));
    const shown = host.querySelector('[data-test="contract-result"]')!.textContent!;
    expect(shown).toContain('03/01-30/РФ');
    expect(shown).toContain('карточка заведена по данным ЕГРЮЛ');
    expect(shown).toContain('Банковские реквизиты контрагента не заполнены');
    [...host.querySelectorAll('button')].find((button) => button.textContent?.includes('Скачать .docx'))!.click(); await flush();
    expect(mocks.download).toHaveBeenCalledWith(77, 'Партнёрский договор.docx');
  });

  it('ликвидированная организация: предупреждение видно, создать нельзя и подтвердить нечем', async () => {
    mocks.party.mockResolvedValue([party('LIQUIDATED')]);
    await mount();
    await type('inn', INN, 400);
    expect(host.querySelector('[data-test="party-state"]')!.textContent).toContain('Ликвидирована');
    expect(host.querySelector('[data-test="party-warning"]')!.textContent).toContain('Организация ликвидирована по данным ЕГРЮЛ');
    expect(host.querySelector('[name="confirmInactive"]')).toBeNull();
    expect(createButton().disabled).toBe(true);
    expect(host.querySelector('[data-test="block-reason"]')!.textContent).toContain('договор с ней создать нельзя');
    await submit();
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('«ликвидируется»: без отметки кнопка недоступна, с отметкой уходит confirmInactive', async () => {
    mocks.party.mockResolvedValue([party('LIQUIDATING')]);
    await mount();
    await type('inn', INN, 400);
    expect(host.querySelector('[data-test="party-warning"]')!.textContent).toContain('в процессе ликвидации');
    expect(createButton().disabled).toBe(true);
    await submit();
    expect(mocks.create).not.toHaveBeenCalled();
    await check('confirmInactive');
    expect(createButton().disabled).toBe(false);
    await submit();
    expect(mocks.create.mock.calls[0]![0]).toMatchObject({ inn: INN, confirmInactive: true });
  });

  it('банк подставляется по девяти цифрам БИК, а счёт уходит без пробелов', async () => {
    mocks.party.mockResolvedValue([party('ACTIVE')]);
    mocks.bank.mockResolvedValue({ name: 'ПАО СБЕРБАНК', bic: '044525225', correspondentAccount: '30101810400000000225', city: 'Москва', address: null, active: true });
    await mount();
    await type('inn', INN, 400);
    await type('bankBik', '04452522', 300);
    expect(mocks.bank).not.toHaveBeenCalled();
    await type('bankBik', '044525225', 300);
    expect(mocks.bank.mock.calls[0]![0]).toBe('044525225');
    const bank = host.querySelector('[data-test="bank-card"]')!.textContent!;
    expect(bank).toContain('ПАО СБЕРБАНК'); expect(bank).toContain('30101810400000000225'); expect(bank).toContain('Москва');
    await type('bankAccount', '4070 2810 9380 0000');
    expect(createButton().disabled).toBe(true);
    await type('bankAccount', '4070 2810 9380 0000 1234');
    expect(createButton().disabled).toBe(false);
    await submit();
    expect(mocks.create.mock.calls[0]![0]).toMatchObject({ bankBik: '044525225', bankAccount: '40702810938000001234' });
  });

  it('из карточки контрагента с ИНН проверка запускается сама, а договор связывается с карточкой и сделкой', async () => {
    mocks.party.mockResolvedValue([party('ACTIVE')]);
    await mount({ counterpartyId: 50, counterpartyTitle: 'ООО «Ромашка»', counterpartyInn: INN, dealId: 12 });
    expect(mocks.party).toHaveBeenCalledTimes(1);
    expect(field('inn').value).toBe(INN);
    expect(field('inn').readOnly).toBe(true);
    await submit();
    expect(mocks.create.mock.calls[0]![0]).toMatchObject({ kind: 'partner', inn: INN, counterpartyId: 50, dealId: 12 });
  });

  async function chooseNda() {
    const nda = host.querySelector<HTMLInputElement>('input[type="radio"][value="nda"]')!;
    nda.checked = true; nda.dispatchEvent(new Event('change', { bubbles: true })); await flush();
  }
  async function typeIn(el: HTMLInputElement, value: string) { el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); await flush(); }

  it('NDA: номер по формату образца, заглушки нет; нужны лица с доступом; без них создать нельзя', async () => {
    mocks.party.mockResolvedValue([party('ACTIVE')]);
    await mount();
    expect(host.querySelector('[data-test="nda-fields"]')).toBeNull();
    await chooseNda();
    expect(host.textContent).toContain('будет присвоен № 01-01/2030');
    expect(host.querySelector('[data-test="stub-warning"]')).toBeNull();
    expect(host.querySelector('[data-test="nda-fields"]')).not.toBeNull();
    await type('inn', INN, 400);
    // Руководитель из ЕГРЮЛ подставлен в первую строку, email ещё нет — создать нельзя.
    const name = host.querySelector<HTMLInputElement>('[name="personName"]')!;
    expect(name.value).toBe('Иванов Иван Иванович');
    expect(createButton().disabled).toBe(true);
    expect(host.querySelector('[data-test="block-reason"]')!.textContent).toContain('верный email');
    await typeIn(host.querySelector<HTMLInputElement>('[name="personEmail"]')!, 'ivanov@romashka.ru');
    expect(createButton().disabled).toBe(false);
    await submit();
    expect(mocks.create.mock.calls[0]![0]).toMatchObject({ kind: 'nda', accessPersons: [{ name: 'Иванов Иван Иванович', email: 'ivanov@romashka.ru' }] });
    expect(mocks.create.mock.calls[0]![0]).not.toHaveProperty('relatedNumber');
  });

  it('NDA: несколько лиц и партнёрское соглашение уходят в запрос; номер без даты — ошибка формы', async () => {
    mocks.party.mockResolvedValue([party('ACTIVE')]);
    await mount(); await chooseNda(); await type('inn', INN, 400);
    await typeIn(host.querySelector<HTMLInputElement>('[name="personEmail"]')!, 'ivanov@romashka.ru');
    [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Добавить лицо'))!.click(); await flush();
    const names = host.querySelectorAll<HTMLInputElement>('[name="personName"]');
    const emails = host.querySelectorAll<HTMLInputElement>('[name="personEmail"]');
    expect(names).toHaveLength(2);
    await typeIn(names[1]!, 'Петрова Анна Сергеевна'); await typeIn(emails[1]!, 'petrova@romashka.ru');
    await typeIn(field('relatedNumber'), '07');
    expect(createButton().disabled).toBe(true);
    expect(host.querySelector('[data-test="block-reason"]')!.textContent).toContain('и номер, и дату');
    await typeIn(field('relatedDate'), '2030-01-10');
    expect(createButton().disabled).toBe(false);
    await submit();
    expect(mocks.create.mock.calls[0]![0]).toMatchObject({ kind: 'nda', relatedNumber: '07', relatedDate: '2030-01-10',
      accessPersons: [{ name: 'Иванов Иван Иванович', email: 'ivanov@romashka.ru' }, { name: 'Петрова Анна Сергеевна', email: 'petrova@romashka.ru' }] });
  });

  it('предупреждение о заглушке остаётся для вида, который сервер отметил заглушкой', async () => {
    mocks.form.mockResolvedValue({ dadata: true, canCreate: true, kinds: [
      { key: 'partner', label: 'Партнёрский договор', nextNumber: '03/01-30/РФ', stub: false },
      { key: 'nda', label: 'NDA', nextNumber: '01-01/2030', stub: true },
    ] });
    mocks.party.mockResolvedValue([party('ACTIVE')]);
    await mount();
    expect(host.querySelector('[data-test="stub-warning"]')).toBeNull();
    await chooseNda();
    expect(host.querySelector('[data-test="stub-warning"]')!.textContent).toContain(CONTRACT_STUB_WARNING);
  });

  it('несколько подразделений: пока КПП не выбран, создать нельзя; выбранный КПП уходит в запрос', async () => {
    mocks.party.mockResolvedValue([party('ACTIVE'), party('ACTIVE', { kpp: '540602001', branch: 'branch', address: 'г. Новосибирск' })]);
    await mount();
    await type('inn', INN, 400);
    expect(host.querySelector('[data-test="party-card"]')).toBeNull();
    expect(createButton().disabled).toBe(true);
    const select = host.querySelector<HTMLSelectElement>('[name="kpp"]')!;
    select.value = '540602001'; select.dispatchEvent(new Event('change', { bubbles: true })); await flush();
    expect(host.querySelector('[data-test="party-card"]')!.textContent).toContain('540602001');
    await submit();
    expect(mocks.create.mock.calls[0]![0]).toMatchObject({ kpp: '540602001' });
  });

  it('DaData недоступна: без карточки контрагента создать нельзя, из карточки — только с отметкой confirmUnverified', async () => {
    mocks.party.mockRejectedValue(Object.assign(new Error('DaData не отвечает'), { status: 409, code: 'dadata_unavailable' }));
    await mount();
    await type('inn', INN, 400);
    expect(host.querySelector('[data-test="unverified"]')!.textContent).toContain('DaData не отвечает');
    expect(host.querySelector('[name="confirmUnverified"]')).toBeNull();
    expect(createButton().disabled).toBe(true);
    app!.unmount(); host.remove();
    await mount({ counterpartyId: 50, counterpartyInn: INN });
    expect(createButton().disabled).toBe(true);
    await check('confirmUnverified');
    await submit();
    expect(mocks.create.mock.calls[0]![0]).toMatchObject({ counterpartyId: 50, confirmUnverified: true });
  });

  it('сервер отказал из-за статуса, которого форма не видела: показан его текст и появляется отметка подтверждения', async () => {
    mocks.party.mockResolvedValue([party('ACTIVE')]);
    mocks.create.mockRejectedValueOnce(Object.assign(new Error('Организация в процессе ликвидации по данным ЕГРЮЛ.'), { status: 409, code: 'party_inactive' }));
    await mount();
    await type('inn', INN, 400); await submit();
    expect(host.querySelector('[data-test="create-error"]')!.textContent).toContain('в процессе ликвидации');
    expect(createButton().disabled).toBe(true);
    await check('confirmInactive'); await submit();
    expect(mocks.create.mock.calls[1]![0]).toMatchObject({ confirmInactive: true });
  });

  it('из карточки филиала передаёт counterpartyId, показывает данные филиала и сохранённого подписанта, не перезаписывая его без ручной правки (#551)', async () => {
    const savedSigner = 'Директора филиала Сидорова Петра Ивановича, действующего на основании доверенности № 5';
    mocks.party.mockResolvedValue([
      {
        ...party('ACTIVE', {
          kpp: '540602001',
          branch: 'branch',
          address: 'г. Новосибирск, ул. Ленина, 1',
          ceoName: 'Сидоров Пётр Иванович',
          ceoPost: 'Директор филиала',
          signerSuggestion: 'Директора филиала Сидорова Петра Ивановича, действующего на основании Устава',
        }),
        savedSigner,
      },
    ]);
    await mount({ counterpartyId: 50, counterpartyTitle: 'ООО «Ромашка» (филиал)', counterpartyInn: INN });

    expect(mocks.party).toHaveBeenCalledTimes(1);
    expect(mocks.party.mock.calls[0]![0]).toBe(INN);
    expect(mocks.party.mock.calls[0]![3]).toBe(50);
    const card = host.querySelector('[data-test="party-card"]')!.textContent!;
    expect(card).toContain('540602001');
    expect(card).toContain('Новосибирск');
    expect(card).toContain('Сидоров Пётр Иванович');
    expect(field('signer').value).toBe(savedSigner);

    // Без ручного редактирования поля signer он не отправляется на сервер как перезапись.
    await submit();
    expect(mocks.create.mock.calls[0]![0]).toMatchObject({ kind: 'partner', inn: INN, counterpartyId: 50 });
    expect(mocks.create.mock.calls[0]![0]).not.toHaveProperty('signer');

    // Если пользователь изменил подписанта вручную — новое значение отправляется.
    app!.unmount(); host.remove();
    await mount({ counterpartyId: 50, counterpartyTitle: 'ООО «Ромашка» (филиал)', counterpartyInn: INN });
    await type('signer', 'Исполнительного директора Петрова Петра Петровича, действующего на основании доверенности');
    await submit();
    expect(mocks.create.mock.calls[1]![0]).toMatchObject({
      counterpartyId: 50,
      signer: 'Исполнительного директора Петрова Петра Петровича, действующего на основании доверенности',
    });
  });

  it('предупреждает об очистке прежнего корр. счёта, если у нового банка его нет в справочнике (#552)', async () => {
    mocks.party.mockResolvedValue([party('ACTIVE')]);
    mocks.bank.mockResolvedValue({ name: 'АО «НОВЫЙ БАНК»', bic: '044525999', correspondentAccount: null, city: 'Москва', address: null, active: true });
    await mount({ counterpartyId: 50, counterpartyInn: INN });
    await type('bankBik', '044525999', 300);
    expect(host.querySelector('[data-test="bank-card"]')!.textContent).toContain('прежний корр. счёт карточки будет очищен');
  });

  it('выключенный шаблон: показывает ошибку сервера 409 и остаётся в форме (#553)', async () => {
    mocks.party.mockResolvedValue([party('ACTIVE')]);
    mocks.create.mockRejectedValueOnce(Object.assign(
      new Error('Шаблон «Партнёрский договор» выключен в настройках шаблонов документов'),
      { status: 409, code: 'template_disabled' },
    ));
    await mount();
    await type('inn', INN, 400);
    await submit();
    expect(host.querySelector('[data-test="create-error"]')!.textContent).toContain('выключен в настройках шаблонов документов');
    expect(host.querySelector('[data-test="contract-result"]')).toBeNull();
  });

  it('некорректный counterpartyKpp (77360100) не пробрасывается в party и create, а корректный 9-значный передаётся', async () => {
    mocks.party.mockResolvedValue([party('ACTIVE')]);
    await mount({ counterpartyId: 50, counterpartyInn: INN, counterpartyKpp: '77360100' });

    expect(mocks.party).toHaveBeenCalledTimes(1);
    expect(mocks.party.mock.calls[0]!.slice(0, 2)).toEqual([INN, null]);
    await submit();
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.create.mock.calls[0]![0]).not.toHaveProperty('kpp');

    app!.unmount(); host.remove();
    vi.clearAllMocks();
    mocks.form.mockResolvedValue({ dadata: true, canCreate: true, kinds: [
      { key: 'partner', label: 'Партнёрский договор', nextNumber: '03/01-30/РФ', stub: false },
    ] });
    mocks.party.mockResolvedValue([party('ACTIVE', { kpp: '540602001', branch: 'branch' })]);
    mocks.create.mockResolvedValue(result());

    await mount({ counterpartyId: 50, counterpartyInn: INN, counterpartyKpp: ' 540602001 ' });
    expect(mocks.party.mock.calls[0]!.slice(0, 2)).toEqual([INN, '540602001']);
    await submit();
    expect(mocks.create.mock.calls[0]![0]).toMatchObject({ counterpartyId: 50, kpp: '540602001' });
  });
});
