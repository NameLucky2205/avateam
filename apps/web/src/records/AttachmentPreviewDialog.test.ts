// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, provide, inject, ref, type App } from 'vue';
import type { RecordAttachment } from '../api';
import AttachmentPreviewDialog from './AttachmentPreviewDialog.vue';

const mocks = vi.hoisted(() => ({ attachmentVersions: vi.fn(), previewOffice: vi.fn(), downloadAttachment: vi.fn() }));
vi.mock('../api', () => ({ api: mocks }));
vi.mock('@/components/ui/dialog', () => {
  const block = { template: '<div><slot /></div>' };
  return { Dialog: block, DialogContent: block, DialogHeader: block, DialogTitle: block };
});
vi.mock('@/components/ui/button', () => ({ Button: { template: '<button><slot /></button>' } }));
vi.mock('@/components/ui/select', () => {
  const SELECT_CTX = Symbol('select-ctx');
  const Select = defineComponent({
    props: { modelValue: String },
    emits: ['update:modelValue'],
    setup(props, { emit, slots }) {
      const ariaLabel = ref('');
      provide(SELECT_CTX, { setAriaLabel: (v: string) => { ariaLabel.value = v; } });
      return () => h('select', {
        'aria-label': ariaLabel.value || undefined,
        value: props.modelValue,
        onChange: (e: Event) => emit('update:modelValue', (e.target as HTMLSelectElement).value),
      }, slots.default?.());
    },
  });
  const SelectTrigger = defineComponent({
    inheritAttrs: false,
    setup(_p, { attrs }) {
      const ctx = inject<{ setAriaLabel: (v: string) => void } | null>(SELECT_CTX, null);
      if (typeof attrs['aria-label'] === 'string') ctx?.setAriaLabel(attrs['aria-label']);
      return () => null;
    },
  });
  const SelectValue = defineComponent({ render: () => null });
  const SelectContent = defineComponent({ setup: (_p, { slots }) => () => slots.default?.() });
  const SelectItem = defineComponent({
    props: { value: String, disabled: Boolean },
    setup(props, { slots }) { return () => h('option', { value: props.value, disabled: props.disabled }, slots.default?.()); },
  });
  return { Select, SelectTrigger, SelectValue, SelectContent, SelectItem };
});
const file = (version: number, ext = 'docx'): RecordAttachment => ({
  id: 2, version, filename: 'Документ.' + ext, createdAt: '2026-01-01T10:00:00Z', source: 'upload',
  size: 15, mimeType: ext === 'pdf' ? 'application/pdf' : null, extracted: null, hasContent: true,
});

let app: App;
let host: HTMLDivElement;
const download = vi.fn();
async function render(attachment: RecordAttachment, compare = false) {
  host = document.createElement('div');
  document.body.appendChild(host);
  app = createApp({ render: () => h(AttachmentPreviewDialog, { attachment, compare, recordId: 7, onDownload: download }) });
  app.mount(host);
  for (let i = 0; i < 6; i++) await nextTick();
}
afterEach(() => {
  if (host?.childElementCount) app?.unmount();
  host?.remove();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe('просмотр истории вложений', () => {
  it('показывает две выбранные версии рядом и скачивает именно выбранную', async () => {
    mocks.attachmentVersions.mockResolvedValue([file(3), file(2), file(1)]);
    mocks.previewOffice.mockImplementation(async (_id: number, version: number) => ({
      kind: 'docx', text: 'Текст редакции ' + version, truncated: version === 2,
    }));
    await render(file(3), true);
    expect(mocks.attachmentVersions).toHaveBeenCalledWith(7, 2, expect.anything());
    expect(Array.from(host.querySelectorAll('pre'), p => p.textContent)).toEqual(['Текст редакции 2', 'Текст редакции 3']);
    expect(host.textContent).toContain('Показана часть документа');
    const left = host.querySelector<HTMLSelectElement>('select[aria-label="Левая версия"]')!;
    left.value = '1';
    left.dispatchEvent(new Event('change'));
    for (let i = 0; i < 4; i++) await nextTick();
    expect(host.querySelector('pre')?.textContent).toBe('Текст редакции 1');
    host.querySelector<HTMLButtonElement>('section button')!.click();
    expect(download).toHaveBeenCalledWith(expect.objectContaining({ id: 2, version: 1 }));
    host.querySelector<HTMLButtonElement>('button')!.click();
    await nextTick();
    expect(host.querySelectorAll('section')).toHaveLength(1);
  });

  it('отображает ячейки как текст, не создавая HTML-элементов и ссылок, и выравнивает строки по maxCols', async () => {
    mocks.previewOffice.mockResolvedValue({
      kind: 'xlsx',
      sheet: 'Смета',
      rows: [
        { number: 1, cells: ['<b>Сумма</b>', '42', 'Примечание'] },
        { number: 2, cells: ['Итого'] },
      ],
      truncated: false,
    });
    await render(file(1, 'xlsx'));
    expect(host.querySelector('td')?.textContent).toBe('<b>Сумма</b>');
    expect(host.querySelector('td b, td a')).toBeNull();
    expect(host.querySelector('table')?.getAttribute('aria-label')).toBe('Смета');
    const trs = [...host.querySelectorAll('tbody tr')];
    expect(trs).toHaveLength(2);
    expect(trs[0]!.querySelectorAll('td')).toHaveLength(3);
    expect(trs[1]!.querySelectorAll('td')).toHaveLength(3);
    expect(mocks.downloadAttachment).not.toHaveBeenCalled();
  });

  it('не передаёт во фрейм файл с подменённым типом PDF', async () => {
    mocks.downloadAttachment.mockResolvedValue(new Blob(['<html>не PDF</html>'], { type: 'application/pdf' }));
    await render(file(1, 'pdf'));
    expect(host.querySelector('iframe')).toBeNull();
    expect(host.textContent).toContain('не соответствует формату PDF');
  });

  it('передаёт PDF встроенному просмотрщику браузера и освобождает ссылку при закрытии', async () => {
    mocks.downloadAttachment.mockResolvedValue(new Blob(['%PDF-1.6']));
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('about:blank');
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    await render(file(1, 'pdf'));
    expect(mocks.downloadAttachment).toHaveBeenCalledWith(2, 1, expect.anything());
    const viewer = host.querySelector('iframe');
    expect(viewer?.getAttribute('src')).toBe('about:blank');
    expect(viewer?.hasAttribute('sandbox')).toBe(false);
    expect(vi.mocked(URL.createObjectURL).mock.calls[0]?.[0]).toMatchObject({ type: 'application/pdf' });
    app.unmount();
    expect(revoke).toHaveBeenCalledWith('about:blank');
  });
});
