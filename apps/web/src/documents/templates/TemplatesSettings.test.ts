// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
const { create, list, defaults, saveDefaults } = vi.hoisted(() => ({
  create: vi.fn(), list: vi.fn(), defaults: vi.fn(), saveDefaults: vi.fn(),
}));
vi.mock('./templates-api', () => ({ TEMPLATE_MAX_BYTES: 10 * 1024 * 1024, templatesApi: {
  create, list, defaults, saveDefaults, fields: async () => ({ groups: {}, fields: [] }),
} }));
vi.mock('./OwnPartyPicker.vue', () => ({ default: { render: () => null } }));
vi.mock('./TemplateSettingsForm.vue', () => ({ default: { render: () => null } }));
vi.mock('../../auth', () => ({ authHeader: () => ({}) }));
vi.mock('../../api', () => ({ api: { record: vi.fn() } }));
import TemplatesSettings from './TemplatesSettings.vue';
let app: App; let host: HTMLDivElement;
const flush = async () => { await Promise.resolve(); await Promise.resolve(); await nextTick(); };
beforeEach(() => {
  create.mockReset().mockImplementation(async (_file, meta) => ({ id: 3, name: meta.name, isActive: meta.isActive,
    objectTypeKey: 'contract', contractKind: null, settings: { numberRule: '{seq:3}/{yy}', series: '' }, current: null }));
  list.mockReset().mockResolvedValue([]); defaults.mockReset().mockResolvedValue({ ownPartyId: null, city: '' }); saveDefaults.mockReset();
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
