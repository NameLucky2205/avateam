// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';

const { searchRecords, updateRecord, toast } = vi.hoisted(() => ({
  searchRecords: vi.fn(),
  updateRecord: vi.fn(),
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }),
}));
vi.mock('../api', () => ({ api: { searchRecords, updateRecord } }));
vi.mock('@/components/ui/sonner', () => ({ toast }));

import MailContactOrg from './MailContactOrg.vue';

const BODY = 'Добрый день!\nПрошу добавить эти позиции в каталог\n\nЗав. отделом ГБУ РФ ЦГБ №2\nС уважением, Елена Петровна Морозова';
const cgb2 = { id: 5158, title: 'ГБУ РФ "ЦГБ №2"', data: { inn: '7700000016' } };

const flush = async (): Promise<void> => {
  for (let i = 0; i < 15; i++) { await Promise.resolve(); await nextTick(); }
};
let app: App | null = null;
let changed: unknown[] = [];

async function mount(org: { id: number; name: string } | null): Promise<void> {
  const host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    render: () => h(MailContactOrg, {
      contactId: 5150, contactName: 'Елена Петровна Морозова', org, bodyText: BODY,
      onChanged: (o: unknown) => changed.push(o),
    }),
  });
  app.mount(host);
  await flush();
}
const button = (text: string): HTMLButtonElement | undefined =>
  [...document.body.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes(text));

beforeEach(() => {
  changed = [];
  searchRecords.mockReset().mockImplementation(async ({ filter }: { filter: { items: { value: string }[] } }) =>
    ({ data: filter.items[0]!.value === 'ЦГБ №2' ? [cgb2] : [], meta: { total: null, page: 1, limit: 8 } }));
  updateRecord.mockReset().mockResolvedValue({});
  toast.success.mockClear();
});
afterEach(() => { app?.unmount(); app = null; document.body.innerHTML = ''; });

// Владелец 09.12.2026: «хочу прикрепить контакт к контрагенту ЦГБ №2, а кнопки
// нет; в подписи написано Зав. отделом ГБУ РФ ЦГБ №2 — пусть ищет сам».
describe('организация контакта в письме', () => {
  it('видно, к какой организации прикреплён контакт', async () => {
    await mount({ id: 5140, name: 'C0131, ГБУ РФ ГБ №2' });
    expect(document.body.textContent).toContain('C0131, ГБУ РФ ГБ №2');
    expect(button('сменить')).toBeDefined();
  });

  it('«Прикрепить к организации» сразу ищет по подписи и прикрепляет выбранную', async () => {
    await mount(null);
    button('Прикрепить к организации')!.click();
    await flush();
    expect(searchRecords.mock.calls[0]![0]).toMatchObject({ objectTypeKey: 'counterparty' });
    expect(document.body.textContent).toContain('Найдено по подписи письма: «ЦГБ №2»');
    button('ГБУ РФ "ЦГБ №2"')!.click();
    await flush();
    expect(updateRecord).toHaveBeenCalledWith(5150, { counterpartyId: 5158 });
    expect(changed).toEqual([{ id: 5158, name: 'ГБУ РФ "ЦГБ №2"' }]);
    expect(toast.success).toHaveBeenCalled();
  });
});
