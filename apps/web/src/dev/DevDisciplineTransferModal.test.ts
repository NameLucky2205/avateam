// @vitest-environment happy-dom
// Перенос направления из тегов: сначала предпросмотр, запись только по кнопке.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';

const mocks = vi.hoisted(() => ({ disciplineFromTags: vi.fn() }));
vi.mock('../api', () => ({ api: { boards: mocks } }));
vi.mock('@/components/ui/sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/components/ui/dialog', () => {
  const pass = { template: '<div><slot /></div>' };
  return {
    Dialog: { props: ['open'], template: '<div v-if="open"><slot /></div>' },
    DialogContent: pass, DialogHeader: pass, DialogTitle: pass, DialogFooter: pass,
  };
});

import DevDisciplineTransferModal from './DevDisciplineTransferModal.vue';
import { chooseOption } from './dev-select.test-helper';
import { toast } from '@/components/ui/sonner';

const zero = {
  frontend: 0, backend: 0, mobile: 0, devops: 0, qa: 0, design: 0, motion: 0, management: 0, content: 0, docs: 0,
};
const report = (over: Record<string, unknown> = {}) => ({
  dryRun: true, undo: false, candidates: 0, byDiscipline: { ...zero }, ambiguous: 0, untagged: 0, changed: 0, sample: [], ...over,
});
const forward = report({
  candidates: 100, byDiscipline: { ...zero, frontend: 40, management: 12 }, ambiguous: 8, untagged: 40,
  sample: [{ recordId: 1, title: 'Вёрстка формы', tags: ['Frontend'], discipline: 'frontend' }],
});

let host: HTMLDivElement;
let app: App | null = null;
const open = ref(false);
const onApplied = vi.fn();
const flush = async () => { await new Promise((r) => setTimeout(r, 0)); await nextTick(); };
const q = <T extends Element = HTMLElement>(test: string) => host.querySelector<T>(`[data-test="${test}"]`);

async function show(undoCount = 0): Promise<void> {
  mocks.disciplineFromTags.mockImplementation(async (body: { dryRun?: boolean; undo?: boolean }) => {
    if (body.dryRun === false) return report({ dryRun: false, undo: body.undo === true, changed: body.undo ? undoCount : 52 });
    return body.undo ? report({ undo: true, candidates: undoCount }) : forward;
  });
  app = createApp({
    render: () => h(DevDisciplineTransferModal, {
      open: open.value, 'onUpdate:open': (v: boolean) => { open.value = v; }, onApplied,
    }),
  });
  app.mount(host);
  open.value = true;
  await flush();
  await flush();
}

beforeEach(() => {
  vi.clearAllMocks();
  open.value = false;
  host = document.createElement('div');
  document.body.appendChild(host);
});
afterEach(() => { app?.unmount(); app = null; host.remove(); });

describe('перенос направления из тегов', () => {
  it('открытие только считает: два запроса предпросмотра, ни одной записи', async () => {
    await show();
    expect(mocks.disciplineFromTags.mock.calls.map(([b]) => b)).toEqual([{ dryRun: true }, { dryRun: true, undo: true }]);
    expect(q('discipline-transfer-summary')!.textContent).toContain('Задач без направления: 100');
    expect(q('discipline-transfer-summary')!.textContent).toContain('Получат направление: 52');
    expect([...host.querySelectorAll('[data-test="discipline-transfer-rows"] li')].map((li) => li.textContent))
      .toEqual(['Frontend40', 'Management12']);
    expect(q('discipline-transfer-skipped')!.textContent).toContain('спорных — 8');
    expect(q('discipline-transfer-skipped')!.textContent).toContain('без подходящих тегов — 40');
    expect(q('discipline-transfer-sample')!.textContent).toContain('Frontend → Frontend');
    expect(q('discipline-transfer-undo-block')).toBeNull();
  });

  it('кнопка называет число задач, записывает и сообщает доске', async () => {
    await show();
    const confirm = q<HTMLButtonElement>('discipline-transfer-confirm')!;
    expect(confirm.textContent).toContain('Проставить у 52 задач');
    confirm.click();
    await flush();
    expect(mocks.disciplineFromTags).toHaveBeenLastCalledWith({ dryRun: false });
    expect(toast.success).toHaveBeenCalledWith('Направление проставлено у задач: 52');
    expect(onApplied).toHaveBeenCalledTimes(1);
    expect(open.value).toBe(false);
  });

  it('нечего переносить — кнопки записи нет', async () => {
    mocks.disciplineFromTags.mockResolvedValue(report({ candidates: 5, untagged: 5 }));
    app = createApp({ render: () => h(DevDisciplineTransferModal, { open: open.value, onApplied }) });
    app.mount(host);
    open.value = true;
    await flush(); await flush();
    expect(q('discipline-transfer-confirm')).toBeNull();
  });

  it('отмена переноса — в два нажатия, и только когда есть что отменять', async () => {
    await show(52);
    const undo = q<HTMLButtonElement>('discipline-transfer-undo')!;
    expect(undo.textContent).toContain('Отменить перенос');
    undo.click();
    await flush();
    expect(mocks.disciplineFromTags).toHaveBeenCalledTimes(2);
    expect(undo.textContent).toContain('Точно снять у 52 задач?');
    undo.click();
    await flush();
    expect(mocks.disciplineFromTags).toHaveBeenLastCalledWith({ dryRun: false, undo: true });
    expect(toast.success).toHaveBeenCalledWith('Направление снято у задач: 52');
    expect(onApplied).toHaveBeenCalledTimes(1);
  });

  it('спорные: сочетания видны, смена правила пересчитывает и уходит в запись', async () => {
    const withCombos = (mode: string) => report({
      candidates: 100, ambiguous: mode === 'skip' ? 8 : 0, resolved: mode === 'skip' ? 0 : 8, ambiguousMode: mode,
      byDiscipline: { ...zero, frontend: mode === 'skip' ? 40 : 48 }, untagged: 52,
      ambiguousCombos: [{ disciplines: ['frontend', 'backend'], count: 8, resolvesTo: mode === 'priority' ? 'frontend' : null }],
    });
    mocks.disciplineFromTags.mockImplementation(async (body: { dryRun?: boolean; undo?: boolean; ambiguous?: string }) => {
      if (body.undo) return report({ undo: true });
      if (body.dryRun === false) return report({ dryRun: false, changed: 48 });
      return withCombos(body.ambiguous ?? 'skip');
    });
    app = createApp({ render: () => h(DevDisciplineTransferModal, { open: open.value, onApplied }) });
    app.mount(host);
    open.value = true;
    await flush(); await flush();
    expect(q('discipline-transfer-ambiguous')!.textContent).toContain('Спорные задачи (8)');
    expect(q('discipline-transfer-combos')!.textContent).toContain('Frontend + Backend');
    expect(q('discipline-transfer-confirm')!.textContent).toContain('Проставить у 40 задач');

    await chooseOption('discipline-transfer-mode', 'взять по приоритету');
    await flush(); await flush();
    expect(mocks.disciplineFromTags).toHaveBeenCalledWith({ dryRun: true, ambiguous: 'priority' });
    expect(q('discipline-transfer-combos')!.textContent).toContain('→ Frontend');
    expect(q('discipline-transfer-ambiguous')!.textContent).toContain('Спорные задачи (8)');
    const confirm = q<HTMLButtonElement>('discipline-transfer-confirm')!;
    expect(confirm.textContent).toContain('Проставить у 48 задач');
    confirm.click();
    await flush();
    expect(mocks.disciplineFromTags).toHaveBeenLastCalledWith({ dryRun: false, ambiguous: 'priority' });
  });

  it('ошибка предпросмотра видна, кнопки записи нет', async () => {
    mocks.disciplineFromTags.mockRejectedValue(new Error('Недостаточно прав'));
    app = createApp({ render: () => h(DevDisciplineTransferModal, { open: open.value, onApplied }) });
    app.mount(host);
    open.value = true;
    await flush(); await flush();
    expect(q('discipline-transfer-error')!.textContent).toBe('Недостаточно прав');
    expect(q('discipline-transfer-confirm')).toBeNull();
  });
});
