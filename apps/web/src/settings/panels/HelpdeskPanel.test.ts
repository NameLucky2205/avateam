// @vitest-environment happy-dom
// Unit-тесты GitLab #569: HelpdeskPanel не удаляет частично заполненные шаблоны
// ответов молча, показывает понятные inline-ошибки и сохраняет ввод в форме.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import HelpdeskPanel from './HelpdeskPanel.vue';

const mocks = vi.hoisted(() => ({
  req: vi.fn(),
  teams: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('../../http', () => ({ req: mocks.req }));
vi.mock('../../api', () => ({ api: { teams: mocks.teams, mail: { setTeamFeed: vi.fn() } } }));
vi.mock('./HelpdeskRoutingPanel.vue', () => ({ default: { render: () => null } }));
vi.mock('./HelpdeskSlaPreview.vue', () => ({ default: { render: () => null } }));
vi.mock('@/components/ui/sonner', () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError },
}));

let app: App;
let host: HTMLDivElement;

const flush = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
};

const baseSettings = {
  distribution: { mode: 'queue', updatedAt: null },
  lines: [],
  mailboxes: [],
  sla: { schedule: null, levels: {} },
  slaStatuses: [],
};

async function mountPanel(initialTemplates: Array<{ id: string; title: string; text: string }>) {
  mocks.teams.mockResolvedValue([]);
  mocks.req.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url === '/api/helpdesk/reply-templates' && !init) return initialTemplates;
    if (url === '/api/helpdesk/reply-templates' && init?.method === 'PUT') return JSON.parse(String(init.body));
    if (url.startsWith('/api/helpdesk/stats')) return { days: 7, operators: [], queue: { waiting: 0, oldestWaitingSeconds: null } };
    if (url === '/api/helpdesk/settings') return baseSettings;
    return {};
  });
  host = document.createElement('div');
  document.body.append(host);
  app = createApp(HelpdeskPanel);
  app.mount(host);
  await flush();
}

function clickButton(label: string): void {
  const btn = [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === label);
  if (!btn) throw new Error(`Button not found: ${label}`);
  btn.click();
}

function setField(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function putCalls(): Array<[string, RequestInit]> {
  return mocks.req.mock.calls.filter(([url, init]) => url === '/api/helpdesk/reply-templates' && init?.method === 'PUT') as Array<[string, RequestInit]>;
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  app.unmount();
  host.remove();
});

describe('HelpdeskPanel — шаблоны ответов клиенту (GitLab #569)', () => {
  it('блокирует сохранение нового шаблона без названия, показывает ошибку и сохраняет введённый текст', async () => {
    await mountPanel([{ id: 't1', title: 'Приняли', text: 'Обращение принято.' }]);

    clickButton('Добавить шаблон');
    await nextTick();

    const titles = host.querySelectorAll<HTMLInputElement>('input[aria-label="Название шаблона"]');
    const texts = host.querySelectorAll<HTMLTextAreaElement>('textarea[aria-label="Текст шаблона"]');
    expect(titles).toHaveLength(2);
    setField(texts[1]!, 'Ответим в течение часа.');
    await nextTick();

    clickButton('Сохранить шаблоны');
    await flush();

    expect(putCalls()).toHaveLength(0);
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
    expect(titles[1]!.getAttribute('aria-invalid')).toBe('true');
    const alerts = [...host.querySelectorAll('[role="alert"]')].map((el) => el.textContent?.trim());
    expect(alerts).toContain('У шаблона нужно название');
    // Данные в форме не пропали
    expect(host.querySelectorAll('textarea[aria-label="Текст шаблона"]')).toHaveLength(2);
    expect(host.querySelectorAll<HTMLTextAreaElement>('textarea[aria-label="Текст шаблона"]')[1]!.value).toBe('Ответим в течение часа.');
  });

  it('не удаляет существующий шаблон при очистке текста и позволяет сохранить после исправления', async () => {
    await mountPanel([{ id: 't1', title: 'Приняли', text: 'Обращение принято.' }]);

    const text = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Текст шаблона"]')!;
    setField(text, '   ');
    await nextTick();

    clickButton('Сохранить шаблоны');
    await flush();

    expect(putCalls()).toHaveLength(0);
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
    expect(text.getAttribute('aria-invalid')).toBe('true');
    expect([...host.querySelectorAll('[role="alert"]')].map((el) => el.textContent?.trim())).toContain('Шаблон пустой');
    expect(host.querySelector<HTMLInputElement>('input[aria-label="Название шаблона"]')!.value).toBe('Приняли');

    // После заполнения текста ошибка исчезает и сохранение проходит
    setField(text, 'Новый текст ответа.');
    await nextTick();
    expect(host.querySelectorAll('[role="alert"]')).toHaveLength(0);

    clickButton('Сохранить шаблоны');
    await flush();

    expect(putCalls()).toHaveLength(1);
    expect(JSON.parse(String(putCalls()[0]![1].body))).toEqual([
      { id: 't1', title: 'Приняли', text: 'Новый текст ответа.' },
    ]);
    expect(mocks.toastSuccess).toHaveBeenCalledWith('Шаблоны ответов сохранены');
  });

  it('отбрасывает только полностью пустые черновики при сохранении', async () => {
    await mountPanel([{ id: 't1', title: 'Приняли', text: 'Обращение принято.' }]);

    clickButton('Добавить шаблон');
    await nextTick();
    expect(host.querySelectorAll('input[aria-label="Название шаблона"]')).toHaveLength(2);

    clickButton('Сохранить шаблоны');
    await flush();

    expect(putCalls()).toHaveLength(1);
    expect(JSON.parse(String(putCalls()[0]![1].body))).toEqual([
      { id: 't1', title: 'Приняли', text: 'Обращение принято.' },
    ]);
    expect(mocks.toastSuccess).toHaveBeenCalledWith('Шаблоны ответов сохранены');
  });
});
