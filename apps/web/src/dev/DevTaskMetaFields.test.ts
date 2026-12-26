// @vitest-environment happy-dom
// Поле «Направление» в карточке задачи (GitLab #359).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, type App } from 'vue';
import { chooseOption, optionLabels, selectText } from './dev-select.test-helper';
import DevTaskMetaFields from './DevTaskMetaFields.vue';

let host: HTMLDivElement;
let app: App | null = null;
const onSetMeta = vi.fn();
const q = <T extends Element = HTMLElement>(test: string) => host.querySelector<T>(`[data-test="${test}"]`);

function mount(props: Record<string, unknown>): void {
  app = createApp({
    render: () => h(DevTaskMetaFields, {
      recordId: 1, severity: null, component: null, environment: null, mayEdit: true, onSetMeta, ...props,
    }),
  });
  app.mount(host);
}

beforeEach(() => {
  vi.clearAllMocks();
  host = document.createElement('div');
  document.body.appendChild(host);
});
afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
});

describe('направление в карточке задачи', () => {
  it('пустое по умолчанию; выбор сохраняет канонический ключ, «—» снимает', async () => {
    mount({});
    expect(selectText('discipline-select')).toBe('—');
    expect(await optionLabels('discipline-select')).toEqual([
      '—', 'Frontend', 'Backend', 'Mobile', 'DevOps', 'QA', 'UX/UI', 'Motion', 'Management', 'Контент', 'Документация',
    ]);
    await chooseOption('discipline-select', 'Management');
    expect(onSetMeta).toHaveBeenCalledWith('discipline', 'management');
    // Прежние строки на месте.
    expect(q('severity-row')).not.toBeNull();
    expect(q('component-row')).not.toBeNull();
    expect(q('environment-row')).not.toBeNull();
  });

  it('показывает сохранённое, в том числе записанное старым написанием; повторный выбор не шлёт правку', async () => {
    mount({ discipline: 'UX/UI' });
    expect(selectText('discipline-select')).toBe('UX/UI');
    await chooseOption('discipline-select', 'UX/UI');
    expect(onSetMeta).not.toHaveBeenCalled();
    await chooseOption('discipline-select', '—');
    expect(onSetMeta).toHaveBeenCalledWith('discipline', null);
  });

  it('без права править — только чтение', () => {
    mount({ discipline: 'motion', mayEdit: false });
    expect(q('discipline-select')).toBeNull();
    expect(q('discipline-readonly')?.textContent).toBe('Motion');
  });
});
