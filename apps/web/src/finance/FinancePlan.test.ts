// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import { setLocale } from '@/i18n';
import FinancePlan from './FinancePlan.vue';
import { emptyRow } from './bdr-view';
import type { PlanControlReport } from '../api';
import { confirmDialogState, resetConfirmDialogs, resolveConfirmDialog } from '../lib/confirm-dialog';

const api = vi.hoisted(() => ({
  read: vi.fn(), save: vi.fn(), articles: vi.fn(), error: vi.fn(), info: vi.fn(), success: vi.fn(),
  control: vi.fn(), transition: vi.fn(), fill: vi.fn(),
}));
vi.mock('../api', () => ({ api: { finance: {
  bdr: api.read, moneyPlan: api.read, savePlan: api.save, saveMoneyPlan: api.save,
  bdrArticles: api.articles, moneyPlanItems: api.articles,
  planControl: api.control, changePlanControl: api.transition, fillPlan: api.fill,
} } }));
vi.mock('@/components/ui/sonner', () => ({ toast: { error: api.error, success: api.success, info: api.info } }));
vi.mock('@/components/ui/select', async () => {
  const { defineComponent, h } = await import('vue');
  const SelectTrigger = defineComponent({ name: 'MockSelectTrigger', render: () => null });
  const Select = defineComponent({
    props: { modelValue: String, disabled: Boolean, name: String },
    emits: ['update:modelValue'],
    setup(props, { emit, slots }) {
      return () => {
        const nodes = slots.default?.() ?? [];
        const trigger = nodes.find((n) => (n.type as { name?: string } | null)?.name === 'MockSelectTrigger');
        return h('select', {
          name: props.name, disabled: props.disabled, 'aria-label': trigger?.props?.['aria-label'], value: props.modelValue,
          onChange: (e: Event) => emit('update:modelValue', (e.target as HTMLSelectElement).value),
        }, nodes);
      };
    },
  });
  const SelectValue = defineComponent({ render: () => null });
  const SelectContent = defineComponent({ setup: (_p, { slots }) => () => slots.default?.() });
  const SelectItem = defineComponent({
    props: { value: String },
    setup(props, { slots }) { return () => h('option', { value: props.value }, slots.default?.()); },
  });
  return { Select, SelectTrigger, SelectValue, SelectContent, SelectItem };
});
let app: App;
const button = (host: HTMLElement, label: string) => [...host.querySelectorAll('button')]
  .find((el) => el.textContent?.trim() === label)!;
const flush = async () => { await Promise.resolve(); await nextTick(); await Promise.resolve(); await nextTick(); };

function sample(year: number, jan: number) {
  const row = emptyRow('income', 'r1', '90.1', 'Продажи');
  row.plan[0] = jan;
  row.versions[0] = '1234567890.111111';
  row.plan[11] = 200;
  row.versions[11] = 'dec';
  row.planTotal = jan + 200;
  row.fact[0] = row.factTotal = 120;
  const income = { ...row, plan: row.plan.map((n) => n ?? 0) };
  const zeros = row.fact.map(() => 0);
  return { year, rows: [row], income, profit: { ...income }, expense: { fact: zeros, plan: zeros, factTotal: 0, planTotal: 0 },
    factMonths: [1], factAsOf: null, factError: null };
}

afterEach(async () => {
  app.unmount();
  resetConfirmDialogs();
  vi.resetAllMocks();
  await setLocale('ru', { persistRemote: false });
});

it('план денег с неполным фактом сохраняет ввод и скрывает неподтверждённые итоги за год', async () => {
  const host = document.createElement('div');
  const year = new Date().getFullYear();
  api.read.mockResolvedValueOnce({ ...sample(year, 100), incompleteMonths: [`${year}-02`], factError: 'Не хватает статей' });
  app = createApp(FinancePlan, { kind: 'money' });
  app.mount(host);
  await flush();
  const line = () => [...host.querySelectorAll('tbody tr')].find((r) => r.textContent?.includes('Продажи'))!;
  expect(line().children[1]?.textContent?.trim()).toBe('120');
  expect(line().children[2]?.textContent?.trim()).toBe('—');
  expect(line().lastElementChild?.textContent?.trim()).toBe('—');
  button(host, 'План').click();
  await flush();
  expect(line().lastElementChild?.textContent?.trim()).toBe('300');
});

describe.each(['bdr', 'money'] as const)('план %s', (kind) => {
  const year = new Date().getFullYear();
  function controlData(period = year): PlanControlReport {
    const [row] = sample(period, 100).rows;
    return { kind, year: period, months: row!.plan.map((amount, i) => ({
      month: i + 1, state: 'draft', version: 0, revision: 1, token: 'a'.repeat(64),
      hasOtherApprover: true, actions: amount === null ? [] : ['submit'], income: String(amount ?? 0), expense: '0',
      versions: amount === null ? [] : [{ ref: 'r1', section: 'income', version: row!.versions[i]! }],
      cells: amount === null ? 0 : 1, history: [],
    })) };
  }
  const enabled = (period = year) => ({ ...sample(period, 100), planControl: true });
  async function selectMonth(host: HTMLElement, month: number) {
    const el = host.querySelector<HTMLSelectElement>('[aria-label="Месяц плана"]')!;
    el.value = String(month);
    el.dispatchEvent(new Event('change'));
    await flush();
  }
  async function mount() {
    const host = document.createElement('div');
    api.read.mockImplementation(async (year: number) => sample(year, 100));
    app = createApp(FinancePlan, { kind });
    app.mount(host);
    await flush();
    button(host, 'План').click();
    await flush();
    const cell = (i: number) => host.querySelectorAll<HTMLInputElement>('tbody input')[i]!;
    const change = (i: number, value: string) => {
      cell(i).value = value;
      cell(i).dispatchEvent(new Event('change'));
    };
    return { host, cell, change };
  }

  it('передаёт версию из отчёта, а затем версию после записи', async () => {
    const { change } = await mount();
    expect(api.control).not.toHaveBeenCalled();
    api.save.mockResolvedValueOnce({ amount: 101, version: '1234567890.222222' });
    change(0, '101');
    await flush();
    expect(api.save).toHaveBeenLastCalledWith(expect.objectContaining({ version: '1234567890.111111' }));
    api.save.mockResolvedValueOnce({ amount: 102, version: '1234567890.333333' });
    change(0, '102');
    await flush();
    expect(api.save).toHaveBeenLastCalledWith(expect.objectContaining({ version: '1234567890.222222' }));
  });

  it('блокирует утверждённый месяц и массовое заполнение, обновляет статусы после ввода в черновик', async () => {
    const plan = controlData();
    Object.assign(plan.months[0]!, { state: 'approved', actions: ['close'] });
    plan.months[1]!.revision = 3;
    api.read.mockResolvedValueOnce(enabled());
    api.control.mockResolvedValue(plan);
    const { host, cell, change } = await mount();
    expect(api.control).toHaveBeenCalledWith(kind, year);
    expect(cell(0).disabled).toBe(true);
    expect(cell(1).disabled).toBe(false);
    expect(button(host, `Заполнить по ${year - 1}`).disabled).toBe(true);
    change(0, '800');
    expect(api.save).not.toHaveBeenCalled();
    expect(cell(0).value).toBe('100');
    api.save.mockResolvedValueOnce({ amount: 0, version: 'zero' });
    const after = controlData();
    Object.assign(after.months[1]!, { revision: 3, cells: 1, versions: [{ ref: 'r1', section: 'income', version: 'zero' }] });
    api.control.mockResolvedValueOnce(after);
    change(1, '0');
    await flush();
    expect(api.control).toHaveBeenCalledTimes(2);
    expect(button(host, `Заполнить по ${year - 1}`).disabled).toBe(false);
    api.fill.mockResolvedValueOnce({ filled: 3, error: null });
    api.read.mockResolvedValueOnce(enabled());
    button(host, `Заполнить по ${year - 1}`).click();
    await flush();
    expect(confirmDialogState.current?.title).toContain(`Заполнить план ${year}`);
    expect(api.fill).not.toHaveBeenCalled();
    resolveConfirmDialog(false);
    await flush();
    expect(api.fill).not.toHaveBeenCalled();
    button(host, `Заполнить по ${year - 1}`).click();
    await flush();
    resolveConfirmDialog(true);
    await flush();
    expect(api.save).toHaveBeenCalledWith(expect.objectContaining({ month: 2, revision: 3 }));
    expect(api.fill).toHaveBeenCalledWith(kind, year, after.months.map((m) => m.revision));
    expect(api.control).toHaveBeenCalledTimes(3);
    expect(cell(0).disabled).toBe(true);
  });

  it('объясняет ограничение при персональном доступе, сохраняет черновики и историю закрытого месяца', async () => {
    const plan = controlData();
    for (const m of plan.months) {
      m.hasOtherApprover = false;
      m.actions = [];
    }
    Object.assign(plan.months[1]!, { state: 'submitted', actions: ['return'] });
    Object.assign(plan.months[2]!, { state: 'approved', actions: ['close', 'revise'] });
    Object.assign(plan.months[11]!, {
      state: 'closed', version: 3,
      history: [{ at: '2026-02-01T10:00:00Z', userId: 7, revision: 1, action: 'close', reason: 'Итоги сверены' }],
    });
    api.read.mockResolvedValueOnce(enabled());
    api.control.mockResolvedValueOnce(plan);
    const { host, cell } = await mount();
    await selectMonth(host, 1);
    expect(host.textContent).toContain('нужен второй сотрудник');
    expect(host.textContent).not.toContain('Отправить на согласование');
    expect(cell(0).disabled).toBe(false);
    await selectMonth(host, 2);
    button(host, 'Вернуть на доработку').click();
    await flush();
    expect(host.textContent).toContain('повторно согласовать черновик будет невозможно');
    await selectMonth(host, 3);
    button(host, 'Закрыть месяц').click();
    await flush();
    expect(host.textContent).toContain('открыть закрытый месяц будет невозможно');
    await selectMonth(host, 12);
    expect(cell(11).disabled).toBe(true);
    expect(host.textContent).not.toContain('Запросить открытие');
    expect(host.textContent).toContain('нужен второй сотрудник');
    expect(host.querySelector('details')?.textContent).toContain('Итоги сверены');
    expect(api.transition).not.toHaveBeenCalled();
  });

  it('показывает действия согласующего без права ввода и передаёт версию с причиной закрытия', async () => {
    const plan = controlData();
    Object.assign(plan.months[0]!, { state: 'approved', version: 2, actions: ['close'] });
    api.read.mockResolvedValueOnce({ ...enabled(), canEdit: false });
    api.control.mockResolvedValueOnce(plan);
    const { host } = await mount();
    await selectMonth(host, 1);
    expect(host.querySelector('tbody input')).toBeNull();
    expect(host.textContent).not.toContain('Отправить на согласование');
    button(host, 'Закрыть месяц').click();
    await flush();
    const reason = host.querySelector('textarea')!;
    expect(reason.maxLength).toBe(500);
    expect(button(host, 'Подтвердить').disabled).toBe(true);
    reason.value = '  Итоги сверены  ';
    reason.dispatchEvent(new Event('input'));
    await flush();
    const after = controlData();
    Object.assign(after.months[0]!, {
      state: 'closed', version: 3, actions: [],
      history: [{ at: '2026-02-01T10:00:00Z', userId: 7, revision: 1, action: 'close', reason: 'Итоги сверены' }],
    });
    api.transition.mockResolvedValueOnce(after);
    button(host, 'Подтвердить').click();
    await flush();
    expect(api.transition).toHaveBeenCalledWith({
      kind, year, month: 1, action: 'close', version: 2, token: 'a'.repeat(64), reason: 'Итоги сверены',
    });
    expect(host.querySelector('details')?.textContent).toContain('Итоги сверены');
    expect(host.textContent).not.toContain('Закрыть месяц');
  });

  it('отменяет подтверждение при выборе другого месяца и требует перечитать изменённые ячейки', async () => {
    api.read.mockResolvedValueOnce(enabled());
    const plan = controlData();
    plan.months[11]!.versions[0]!.version = 'updated';
    api.control.mockResolvedValueOnce(plan);
    const { host } = await mount();
    await selectMonth(host, 1);
    button(host, 'Отправить на согласование').click();
    await flush();
    expect(button(host, 'Подтвердить').disabled).toBe(false);
    await selectMonth(host, 12);
    expect(host.textContent).not.toContain('Подтвердить');
    expect(host.textContent).toContain('Обновить план');
    expect(api.transition).not.toHaveBeenCalled();
  });

  it('сохраняет просмотр при ошибке проверки и повторяет загрузку по запросу', async () => {
    api.read.mockResolvedValueOnce(enabled()).mockResolvedValueOnce(enabled());
    api.control.mockRejectedValueOnce(new Error('Нет связи')).mockResolvedValueOnce(controlData());
    const { host, cell } = await mount();
    expect(cell(0).value).toBe('100');
    expect(cell(0).disabled).toBe(true);
    expect(host.textContent).toContain('Нет связи');
    button(host, 'Обновить план').click();
    await flush();
    expect(cell(0).disabled).toBe(false);
  });

  it('не применяет запоздалый статус предыдущего года', async () => {
    let finish!: (value: PlanControlReport) => void;
    api.read.mockResolvedValueOnce(enabled()).mockResolvedValueOnce(enabled(year + 1));
    api.control.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; })).mockResolvedValueOnce(controlData(year + 1));
    const { host, cell } = await mount();
    expect(cell(0).disabled).toBe(true);
    host.querySelector<HTMLButtonElement>('[aria-label="Следующий год"]')!.click();
    await flush();
    const previous = controlData();
    previous.months[0]!.state = 'closed';
    finish(previous);
    await flush();
    expect(api.control).toHaveBeenLastCalledWith(kind, year + 1);
    expect(cell(0).disabled).toBe(false);
  });

  it('блокирует повторное решение и не переносит результат отправки на следующий год', async () => {
    let finish!: (value: PlanControlReport) => void;
    api.read.mockResolvedValueOnce(enabled()).mockResolvedValueOnce(enabled(year + 1));
    api.control.mockResolvedValueOnce(controlData()).mockResolvedValueOnce(controlData(year + 1));
    api.transition.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const { host, cell } = await mount();
    await selectMonth(host, 1);
    button(host, 'Отправить на согласование').click();
    await flush();
    const submit = button(host, 'Подтвердить');
    submit.click();
    submit.click();
    await flush();
    expect(api.transition).toHaveBeenCalledTimes(1);
    expect(api.transition).toHaveBeenCalledWith(expect.objectContaining({ action: 'submit', reason: '', month: 1 }));
    expect(cell(0).disabled).toBe(true);
    host.querySelector<HTMLButtonElement>('[aria-label="Следующий год"]')!.click();
    await flush();
    const previous = controlData();
    previous.months[0]!.state = 'submitted';
    finish(previous);
    await flush();
    expect(cell(0).disabled).toBe(false);
    expect(host.textContent).not.toContain('Обновить план');
  });

  it('не подтверждает изменившийся на сервере план повторно без обновления', async () => {
    api.read.mockResolvedValueOnce(enabled());
    api.control.mockResolvedValueOnce(controlData());
    api.transition.mockRejectedValueOnce(Object.assign(new Error('Версия плана изменилась'), { status: 409 }));
    const { host, cell } = await mount();
    await selectMonth(host, 1);
    button(host, 'Отправить на согласование').click();
    await flush();
    button(host, 'Подтвердить').click();
    await flush();
    expect(host.textContent).toContain('Версия плана изменилась');
    expect(host.textContent).toContain('Обновить план');
    expect(host.textContent).not.toContain('Подтвердить');
    expect(cell(0).value).toBe('100');
    expect(cell(0).disabled).toBe(true);
  });

  it('после закрытия соседнего месяца не показывает несохранённую сумму как подтверждённую', async () => {
    const after = controlData();
    after.months[0]!.versions[0]!.version = 'v2';
    after.months[1]!.state = 'closed';
    api.read.mockResolvedValueOnce(enabled());
    api.control.mockResolvedValueOnce(controlData()).mockResolvedValueOnce(after);
    api.save.mockResolvedValueOnce({ amount: 140, version: 'v2' });
    const { cell, change } = await mount();
    change(0, '140');
    cell(1).value = '80';
    cell(1).dispatchEvent(new Event('input'));
    await flush();
    expect(cell(0).value).toBe('140');
    expect(cell(1).value).toBe('');
    expect(cell(1).disabled).toBe(true);
    expect(api.error).toHaveBeenCalledWith(expect.stringContaining('ввод не сохранён'));
  });

  it('наблюдатель видит суммы без действий изменения и заполнения', async () => {
    api.read.mockResolvedValueOnce({ ...sample(2026, 100), canEdit: false, canFill: false });
    const { host } = await mount();
    expect(host.textContent).toContain('только для просмотра');
    expect(host.textContent).not.toContain('Заполнить по');
    expect(host.textContent).not.toContain('Добавить статью');
    expect(host.querySelector('tbody input')).toBeNull();
    expect(host.querySelector('tbody')?.textContent).toContain('100');
  });

  it('ответ прошлого года не меняет новый год', async () => {
    const { host, cell, change } = await mount();
    let finish!: (value: unknown) => void;
    api.save.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    change(0, '811');
    api.read.mockImplementation(async (year: number) => sample(year, 10));
    host.querySelector<HTMLButtonElement>('[aria-label="Следующий год"]')!.click();
    await flush();
    finish({ amount: 811 });
    await flush();
    expect(cell(0).value).toBe('10');
  });

  it.each([true, false])('сохраняет ввод февраля до ухода из ячейки при ответе января (успех %s)', async (success) => {
    const { cell, change } = await mount();
    let finish!: () => void;
    api.save.mockReturnValueOnce(new Promise((resolve, reject) => {
      finish = () => success ? resolve({ amount: 777, version: 'v2' }) : reject(new Error('Ошибка сохранения'));
    }));
    change(0, '777');
    await flush();
    cell(1).value = '555,50';
    cell(1).dispatchEvent(new Event('input'));
    finish();
    await flush();
    expect(cell(1).value).toBe('555,50');
    api.save.mockResolvedValueOnce({ amount: 555.5, version: 'v3' });
    cell(1).dispatchEvent(new Event('change'));
    await flush();
    expect(api.save).toHaveBeenLastCalledWith(expect.objectContaining({ month: 2, amount: 555.5 }));
    expect(cell(1).value).toBe('555,5');
  });

  it('при ошибке января сохраняет подтверждённый февраль и пересчитывает итог', async () => {
    const { host, cell, change } = await mount();
    let reject!: (e: Error) => void;
    api.save.mockReturnValueOnce(new Promise((_, no) => { reject = no; }));
    api.save.mockResolvedValueOnce({ amount: 555.5 });
    change(0, '777');
    await flush();
    expect(cell(0).disabled).toBe(true);
    change(1, '555,50');
    await flush();
    reject(new Error('Ошибка сохранения'));
    await flush();
    expect(cell(0).value).toBe('100');
    expect(cell(1).value).toBe('555,5');
    expect(host.textContent).toContain('855,5');
  });

  it('сравнивает факт с планом за прочитанные месяцы', async () => {
    const { host } = await mount();
    button(host, 'Факт − план').click();
    await flush();
    const row = host.querySelector('tbody tr:nth-child(2)')!;
    expect(row.lastElementChild?.textContent).toBe('+20');
    expect(host.textContent).toContain('Осталось до цели 180');
  });

  it('после очистки заполненной ячейки показывает Undo-тост 7 сек и восстанавливает прежнюю сумму', async () => {
    const { cell, change } = await mount();
    api.save.mockResolvedValueOnce({ amount: null, version: 'cleared-v2' });
    change(0, '');
    await flush();
    expect(api.save).toHaveBeenLastCalledWith(expect.objectContaining({
      month: 1, amount: null, version: '1234567890.111111',
    }));
    expect(cell(0).value).toBe('');
    expect(api.info).toHaveBeenCalledTimes(1);
    const [msg, opts] = api.info.mock.calls[0] as [string, { duration: number; action: { label: string; onClick: () => void } }];
    expect(msg).toContain('Очищено');
    expect(msg).toContain('100');
    expect(opts.duration).toBe(7000);
    expect(opts.action.label).toBe('Отменить');

    api.save.mockResolvedValueOnce({ amount: 100, version: 'restored-v3' });
    opts.action.onClick();
    await flush();
    expect(api.save).toHaveBeenLastCalledWith(expect.objectContaining({
      month: 1, amount: 100, version: 'cleared-v2',
    }));
    expect(cell(0).value).toBe('100');
    expect(api.success).toHaveBeenCalledWith(expect.stringContaining('Восстановлено'));
  });

  it('при ненастроенной 1С в окне «Добавить статью» не зависает на спиннере и показывает сообщение', async () => {
    const { host } = await mount();
    api.articles.mockResolvedValueOnce({ configured: false, articles: [], items: [], message: 'Подключение к 1С не настроено' });
    button(host, 'Добавить статью').click();
    await flush();
    expect(host.textContent).toContain('Подключение к 1С не настроено');
    expect(host.textContent).not.toContain('Загружаю статьи');
  });

  it('«Обновить из 1С» сбрасывает закэшированный список статей «Добавить статью» (#577)', async () => {
    const { host } = await mount();
    const firstList = [{ ref: 'old-1', code: '26.01', title: 'Старая статья' }];
    const secondList = [
      { ref: 'old-1', code: '26.01', title: 'Старая статья' },
      { ref: 'new-2', code: '26.05', title: 'Новый субсчёт из 1С' },
    ];
    api.articles
      .mockResolvedValueOnce(kind === 'money' ? { configured: true, items: firstList } : { configured: true, articles: firstList })
      .mockResolvedValueOnce(kind === 'money' ? { configured: true, items: secondList } : { configured: true, articles: secondList });

    button(host, 'Добавить статью').click();
    await flush();
    expect(api.articles).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain('Старая статья');
    expect(host.textContent).not.toContain('Новый субсчёт из 1С');

    // Жмём «Обновить из 1С» -> кэш статей сбрасывается.
    api.read.mockResolvedValueOnce(sample(year, 100));
    button(host, 'Обновить из 1С').click();
    await flush();
    expect(api.read).toHaveBeenLastCalledWith(year, true);

    button(host, 'Добавить статью').click();
    await flush();
    expect(api.articles).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain('Новый субсчёт из 1С');
  });

  it('в EN-локали редактирует суммы >= 1000 без запятой при фокусе, принимает 6,000 и 1,234.56 и не искажает 5,00 в 5 (#771)', async () => {
    await setLocale('en', { persistRemote: false });
    const host = document.createElement('div');
    api.read.mockImplementation(async (y: number) => sample(y, 5000));
    app = createApp(FinancePlan, { kind });
    app.mount(host);
    await flush();
    button(host, 'Plan').click();
    await flush();
    const cell = (i: number) => host.querySelectorAll<HTMLInputElement>('tbody input')[i]!;

    // В режиме просмотра отображается локализованное 5,000
    expect(cell(0).value).toBe('5,000');

    // При фокусе подставляется неформатированное 5000 — удаление одного 0 даёт 500, а не 5
    cell(0).dispatchEvent(new FocusEvent('focus'));
    expect(cell(0).value).toBe('5000');
    api.save.mockResolvedValueOnce({ amount: 500, version: 'v2' });
    cell(0).value = '500';
    cell(0).dispatchEvent(new Event('input'));
    cell(0).dispatchEvent(new Event('change'));
    cell(0).dispatchEvent(new FocusEvent('blur'));
    await flush();
    expect(api.save).toHaveBeenLastCalledWith(expect.objectContaining({ month: 1, amount: 500 }));
    expect(cell(0).value).toBe('500');

    // Ввод с запятыми-разделителями тысяч ("6,000" и "1,234.56") сохраняется без ошибки
    api.save.mockResolvedValueOnce({ amount: 6000, version: 'v3' });
    cell(0).value = '6,000';
    cell(0).dispatchEvent(new Event('change'));
    await flush();
    expect(api.save).toHaveBeenLastCalledWith(expect.objectContaining({ month: 1, amount: 6000 }));
    expect(cell(0).value).toBe('6,000');

    api.save.mockResolvedValueOnce({ amount: 1234.56, version: 'v4' });
    cell(1).value = '1,234.56';
    cell(1).dispatchEvent(new Event('change'));
    await flush();
    expect(api.save).toHaveBeenLastCalledWith(expect.objectContaining({ month: 2, amount: 1234.56 }));
    expect(cell(1).value).toBe('1,234.56');

    // Фокус и blur без изменений на 1,234.56 не отправляют запрос и восстанавливают 1,234.56
    const callsBefore = api.save.mock.calls.length;
    cell(1).dispatchEvent(new FocusEvent('focus'));
    expect(cell(1).value).toBe('1234.56');
    cell(1).dispatchEvent(new FocusEvent('blur'));
    await flush();
    expect(api.save).toHaveBeenCalledTimes(callsBefore);
    expect(cell(1).value).toBe('1,234.56');

    // Оборванная группировка "5,00" отклоняется ошибкой и не сохраняется как 5
    cell(0).value = '5,00';
    cell(0).dispatchEvent(new Event('change'));
    await flush();
    expect(api.save).toHaveBeenCalledTimes(callsBefore);
    expect(api.error).toHaveBeenCalled();
    expect(cell(0).value).toBe('6,000');
  }, 20_000);

  it('в RU-локали редактирует суммы >= 1000 и дробные с запятой (1 234,56 и 10,5) без искажений (#771)', async () => {
    const host = document.createElement('div');
    api.read.mockImplementation(async (y: number) => sample(y, 1234.56));
    app = createApp(FinancePlan, { kind });
    app.mount(host);
    await flush();
    button(host, 'План').click();
    await flush();
    const cell = (i: number) => host.querySelectorAll<HTMLInputElement>('tbody input')[i]!;

    expect(cell(0).value).toBe('1\u00a0234,56');
    cell(0).dispatchEvent(new FocusEvent('focus'));
    expect(cell(0).value).toBe('1234,56');

    api.save.mockResolvedValueOnce({ amount: 10.5, version: 'v2' });
    cell(0).value = '10,5';
    cell(0).dispatchEvent(new Event('input'));
    cell(0).dispatchEvent(new Event('change'));
    cell(0).dispatchEvent(new FocusEvent('blur'));
    await flush();
    expect(api.save).toHaveBeenLastCalledWith(expect.objectContaining({ month: 1, amount: 10.5 }));
    expect(cell(0).value).toBe('10,5');

    api.save.mockResolvedValueOnce({ amount: 1234.56, version: 'v3' });
    cell(1).value = '1 234,56';
    cell(1).dispatchEvent(new Event('change'));
    await flush();
    expect(api.save).toHaveBeenLastCalledWith(expect.objectContaining({ month: 2, amount: 1234.56 }));
    expect(cell(1).value).toBe('1\u00a0234,56');
  });
});
