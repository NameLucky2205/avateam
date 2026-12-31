// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import HelpdeskRoutingPanel from './HelpdeskRoutingPanel.vue';

const { req, people } = vi.hoisted(() => ({ req: vi.fn(), people: vi.fn() }));
vi.mock('../../http', () => ({ req }));
vi.mock('../../api', () => ({ api: { users: people } }));
vi.mock('../../tasks/TaskRecordPicker.vue', () => ({ default: { render: () => null } }));
vi.mock('@/components/ui/sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const baseRule = { id: 'a', name: 'Поддержка', channel: 'email', enabled: true, clientIds: [], topic: '',
  skill: '', operatorIds: [], keywords: [], responsibleId: null };
let app: App;
let host: HTMLDivElement;
const flush = async () => { await new Promise((resolve) => setTimeout(resolve, 0)); await nextTick(); };

async function mount() {
  req.mockImplementation(async (_url: string, init?: RequestInit) => init
    ? JSON.parse(String(init.body)) : { rules: [baseRule], operatorSkills: [], warningMinutes: 15 });
  people.mockResolvedValue([{ id: 5, name: 'Алексей', kind: 'staff', status: 'active', type: 'user' }]);
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ setup: () => () => h(HelpdeskRoutingPanel, {
    lines: [{ botId: 7, title: 'Отдел', channel: 'telegram' }, { botId: 8, title: 'Другая линия', channel: 'max' }],
    mailboxes: [{ id: 4, address: 'team@example.test', supportLine: true },
      { id: 6, address: 'personal@example.test', supportLine: false }],
  }) });
  app.mount(host);
  await flush();
}

function select(label: string): HTMLSelectElement {
  return [...host.querySelectorAll('label')].find((item) => item.textContent?.trim().startsWith(label))!.querySelector('select')!;
}
async function choose(label: string, value: string) {
  const field = select(label);
  field.value = value;
  field.dispatchEvent(new Event('change', { bubbles: true }));
  await nextTick();
}
async function save() {
  [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Сохранить правила'))!.click();
  await flush();
  const [, init] = req.mock.calls.at(-1)!;
  return JSON.parse(init.body);
}

afterEach(() => { app.unmount(); host.remove(); vi.clearAllMocks(); });
describe('условия распределения', () => {
  it('показывает только ящики поддержки и совместимые линии, сбрасывает источник при смене канала', async () => {
    await mount();
    expect(select('Ящик поддержки').textContent).toContain('team@example.test');
    expect(host.textContent).not.toContain('personal@example.test');
    await choose('Ящик поддержки', '4');
    expect((await save()).rules[0].mailboxId).toBe(4);
    await choose('Канал', 'telegram');
    expect(select('Линия').textContent).toContain('Отдел');
    expect(select('Линия').textContent).not.toContain('Другая линия');
    await choose('Линия', '7');
    expect((await save()).rules[0]).toMatchObject({ channel: 'telegram', botId: 7, mailboxId: null });
    await choose('Канал', 'max');
    expect((await save()).rules[0].botId).toBeNull();
  });

  it('позволяет задать и убрать смену даже без навыков', async () => {
    await mount();
    const shift = host.querySelector<HTMLInputElement>('input[aria-label="Алексей, учитывать смену"]')!;
    expect(shift.checked).toBe(false);
    shift.click();
    await nextTick();
    expect((await save()).operatorSkills).toEqual([{ userId: 5, skills: [],
      shift: { days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00' } }]);
    shift.click();
    await nextTick();
    expect((await save()).operatorSkills).toEqual([]);
  });

  it('показывает деактивированного оператора и ответственного с пометкой и позволяет убрать их (#567)', async () => {
    req.mockImplementation(async (_url: string, init?: RequestInit) => init
      ? JSON.parse(String(init.body))
      : {
          rules: [{ ...baseRule, operatorIds: [5, 9], responsibleId: 9 }],
          operatorSkills: [],
          warningMinutes: 15,
        });
    people.mockResolvedValue([
      { id: 5, login: 'alex', name: 'Алексей', kind: 'staff', status: 'active', type: 'user' },
      { id: 9, login: 'old', name: 'Сергей Уволенный', kind: 'staff', status: 'blocked', type: 'user' },
    ]);
    host = document.createElement('div');
    document.body.append(host);
    app = createApp({ setup: () => () => h(HelpdeskRoutingPanel, {
      lines: [],
      mailboxes: [],
    }) });
    app.mount(host);
    await flush();

    expect(host.textContent).toContain('Сергей Уволенный (неактивен)');
    const removeBtn = [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Убрать');
    expect(removeBtn).toBeDefined();
    removeBtn!.click();
    await nextTick();

    const resetBtn = [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Сбросить');
    expect(resetBtn).toBeDefined();
    resetBtn!.click();
    await nextTick();

    const saved = await save();
    expect(saved.rules[0].operatorIds).toEqual([5]);
    expect(saved.rules[0].responsibleId).toBeNull();
  });
});
