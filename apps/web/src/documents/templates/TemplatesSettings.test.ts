// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
const { create, list, fields, defaults, saveDefaults } = vi.hoisted(() => ({
  create: vi.fn(), list: vi.fn(), fields: vi.fn(), defaults: vi.fn(), saveDefaults: vi.fn(),
}));
vi.mock('./templates-api', () => ({ TEMPLATE_MAX_BYTES: 10 * 1024 * 1024, templatesApi: {
  create, list, defaults, saveDefaults, fields,
} }));
vi.mock('./OwnPartyPicker.vue', async () => {
  const { h } = await import('vue');
  return { default: { props: ['modelValue', 'disabled'], setup: (props: { modelValue: number | null; disabled?: boolean }) =>
    () => h('input', { 'data-test': 'own-party', disabled: props.disabled, value: props.modelValue ?? '' }) } };
});
vi.mock('./TemplateSettingsForm.vue', () => ({ default: { render: () => null } }));
vi.mock('../../auth', () => ({ authHeader: () => ({}) }));
vi.mock('../../api', () => ({ api: { record: vi.fn() } }));
import TemplatesSettings from './TemplatesSettings.vue';
let app: App; let host: HTMLDivElement;
const flush = async () => { await Promise.resolve(); await Promise.resolve(); await nextTick(); };
beforeEach(() => {
  create.mockReset().mockImplementation(async (_file, meta) => ({ id: 3, name: meta.name, isActive: meta.isActive,
    objectTypeKey: 'contract', contractKind: null, settings: { numberRule: '{seq:3}/{yy}', series: '' }, current: null }));
  list.mockReset().mockResolvedValue([]);
  fields.mockReset().mockResolvedValue({ groups: {}, fields: [] });
  defaults.mockReset().mockResolvedValue({ ownPartyId: null, city: '' });
  saveDefaults.mockReset();
});
afterEach(() => { app?.unmount(); host?.remove(); });
async function mount(canManage = true) {
  host = document.createElement('div'); document.body.append(host);
  app = createApp({ render: () => h(TemplatesSettings, { canManage, objectTypes: [{ key: 'contract', name: 'Договор' }] }) });
  app.mount(host); await flush();
}
async function upload() {
  const input = host.querySelector<HTMLInputElement>('input[aria-label="Шаблон Word"]')!;
  Object.defineProperty(input, 'files', { configurable: true, value: [new File(['synthetic'], 'Договор.docx')] });
  input.dispatchEvent(new Event('change', { bubbles: true })); await flush();
}

describe('черновик Word в форме загрузки', () => {
  it('явный выбор создаёт неактивный шаблон и не сохраняет общие настройки', async () => {
    await mount();
    const checkbox = host.querySelector<HTMLButtonElement>('[role="checkbox"]')!;
    expect(checkbox.className).toContain('size-6');
    expect(checkbox.getAttribute('aria-checked')).toBe('false');
    checkbox.click(); await nextTick();
    expect(checkbox.getAttribute('aria-checked')).toBe('true');
    await upload();
    expect(create).toHaveBeenCalledWith(expect.any(File), { name: 'Договор', type: 'contract', isActive: false });
    expect(host.textContent).toContain('выключен — не предлагается');
    expect(host.querySelector('[role="status"]')?.textContent).toContain('Черновик сохранён');
    expect(saveDefaults).not.toHaveBeenCalled();
  });

  it('без выбора сохраняет прежнее активное поведение', async () => {
    await mount(); await upload();
    expect(create).toHaveBeenCalledWith(expect.any(File), expect.objectContaining({ isActive: true }));
  });

  it('сотрудник без управления не получает форму загрузки', async () => {
    await mount(false);
    expect(host.querySelector('input[aria-label="Шаблон Word"]')).toBeNull();
    expect(host.querySelector('[role="checkbox"]')).toBeNull();
  });

  it('предупреждает, если в загруженном .docx не найдено ни одного тега {{…}} (W9-05)', async () => {
    create.mockResolvedValueOnce({
      id: 4, name: 'Без тегов', isActive: true, objectTypeKey: 'contract', contractKind: null,
      settings: { numberRule: '{seq:3}/{yy}', series: '' },
      current: { id: 10, version: 1, filename: 'Договор.docx', sizeBytes: 100, fields: [], createdAt: '2026-12-01T00:00:00Z' },
    });
    await mount();
    await upload();
    expect(host.querySelector('[data-test="zero-tags-warning"]')?.textContent).toContain('двойных фигурных скобках');
    expect(host.textContent).toContain('полей: 0');
  });
});

describe('#754 · блокировка формы «Наша сторона» при ошибке загрузки настроек (HTTP 500)', () => {
  const findButton = (label: string) =>
    [...host.querySelectorAll('button')].find((btn) => btn.textContent?.trim() === label);

  it.each(['list', 'fields', 'defaults'] as const)(
    'при 500 на GET %s форма «Наша сторона» и кнопка «Сохранить» заблокированы и не затирают настройки; после «Повторить» загружаются сохранённые значения',
    async (failing) => {
      const err = new Error('HTTP 500');
      if (failing === 'list') list.mockRejectedValueOnce(err);
      else if (failing === 'fields') fields.mockRejectedValueOnce(err);
      else defaults.mockRejectedValueOnce(err);

      await mount();
      const saveBtn = findButton('Сохранить')!;
      const retryBtn = findButton('Повторить')!;
      const cityInput = [...host.querySelectorAll<HTMLInputElement>('input')].find((el) => el.closest('label')?.textContent?.includes('Город заключения'))!;
      const ownPartyInput = host.querySelector<HTMLInputElement>('[data-test="own-party"]')!;
      const vatTrigger = host.querySelector<HTMLButtonElement>('[aria-label="НДС"]')!;

      expect(saveBtn.disabled).toBe(true);
      expect(cityInput.disabled).toBe(true);
      expect(ownPartyInput.disabled).toBe(true);
      expect(vatTrigger.disabled).toBe(true);
      expect(host.querySelector('[role="alert"]')?.textContent).toContain('HTTP 500');

      saveBtn.click();
      await flush();
      expect(saveDefaults).not.toHaveBeenCalled();

      // Сбой устранён: нажимаем «Повторить» — загружаются реальные сохранённые настройки и форма разблокируется.
      const saved = { ownPartyId: 42, vatRate: 20, city: 'Якутск' };
      defaults.mockResolvedValueOnce(saved);
      saveDefaults.mockResolvedValueOnce(saved);
      retryBtn.click();
      await flush();

      expect(saveBtn.disabled).toBe(false);
      expect(cityInput.disabled).toBe(false);
      expect(ownPartyInput.disabled).toBe(false);
      expect(cityInput.value).toBe('Якутск');
      expect(ownPartyInput.value).toBe('42');

      saveBtn.click();
      await flush();
      expect(saveDefaults).toHaveBeenCalledWith(saved);
    },
  );
});
