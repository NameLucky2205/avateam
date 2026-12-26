// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, ref, type App } from 'vue';

const { rulesMock, toastMock } = vi.hoisted(() => ({
  rulesMock: vi.fn(),
  toastMock: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock('../../api', () => ({
  api: {
    mail: {
      rules: rulesMock,
      createRule: vi.fn(),
      updateRule: vi.fn(),
      deleteRule: vi.fn(),
    },
  },
}));
vi.mock('@/components/ui/sonner', () => ({ toast: toastMock }));
vi.mock('../use-mail', () => ({
  useMail: () => ({
    labels: ref([{ id: 1, name: 'Важное', color: '#ef4444' }]),
    activeLabel: ref<number | null>(null),
    mailAccounts: ref([{ id: 10, email: 'sales@example.com' }]),
    activeAccountId: ref<number | null>(null),
    activeFolder: ref('inbox'),
    activeFolderLabel: ref('Входящие'),
    loadLabels: vi.fn().mockResolvedValue(undefined),
    loadThreads: vi.fn().mockResolvedValue(undefined),
    loadFolders: vi.fn().mockResolvedValue(undefined),
    selectLabel: vi.fn(),
    createLabel: vi.fn(),
    updateLabel: vi.fn(),
    deleteLabel: vi.fn(),
  }),
}));

import MailSettingsRules from './MailSettingsRules.vue';

let app: App | null = null;
let host: HTMLDivElement;

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  rulesMock.mockResolvedValue([]);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host?.remove();
});

describe('MailSettingsRules: UI Kit контролы и прокрутка формы (W2-02, P2)', () => {
  it('по клику «Новое правило» открывает форму без нативных select/checkbox и прокручивает к ней', async () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;

    host = document.createElement('div');
    document.body.append(host);
    app = createApp(MailSettingsRules);
    app.mount(host);
    await flush();

    const addBtn = host.querySelector<HTMLButtonElement>('[data-testid="mail-rule-new"]')!;
    addBtn.click();
    await flush();

    const form = host.querySelector<HTMLFormElement>('[data-testid="mail-rule-form"]');
    expect(form).not.toBeNull();
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'nearest' });
    expect(form!.querySelectorAll('select')).toHaveLength(0);
    expect(form!.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);
    expect(form!.querySelectorAll('[role="combobox"]')).toHaveLength(4);
    expect(form!.querySelectorAll('[role="checkbox"]')).toHaveLength(3);
  });
});
