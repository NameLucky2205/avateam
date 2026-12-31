import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Viewer } from '../../../records.js';

const mocks = vi.hoisted(() => ({
  getRecord: vi.fn(),
  isRecordAuditor: vi.fn(),
  can: vi.fn(),
  getDocxTemplate: vi.fn(),
  getDocumentDefaults: vi.fn(),
  getTerms: vi.fn(),
  fillTemplate: vi.fn(),
  templateVersionBytes: vi.fn(),
  putFile: vi.fn(),
  query: vi.fn(),
}));

vi.mock('../../../db.js', () => ({ pool: { query: mocks.query }, tx: vi.fn() }));
vi.mock('../../../metamodel.js', () => ({ accountId: async () => 1, accountTimezone: async () => 'UTC' }));
vi.mock('../../../records.js', () => ({
  getRecord: mocks.getRecord,
  isRecordAuditor: mocks.isRecordAuditor,
}));
vi.mock('../../../permissions.js', () => ({ can: mocks.can }));
vi.mock('../../../files/storage.js', () => ({ putFile: mocks.putFile }));
vi.mock('../../model.js', () => ({ getTerms: mocks.getTerms }));
vi.mock('../settings.js', () => ({ getDocumentDefaults: mocks.getDocumentDefaults }));
vi.mock('../store.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../store.js')>();
  return { ...actual, getDocxTemplate: mocks.getDocxTemplate, templateVersionBytes: mocks.templateVersionBytes };
});
vi.mock('../docx/fill.js', () => ({ fillTemplate: mocks.fillTemplate }));
vi.mock('../docx/text.js', () => ({ docxContent: () => ({ blocks: [] }) }));

import { generateEdition, previewEdition } from '../editions.js';

const member: Viewer = { userId: 82, role: 'member', isStaff: true };

function templateWith(fields: Array<{ key: string; optional: boolean }>) {
  return {
    id: 1,
    name: 'Договор услуг',
    objectTypeKey: 'contract',
    contractKind: null,
    isActive: true,
    systemKey: null,
    settings: { series: '', numberRule: '' },
    current: { id: 10, version: 1, filename: 'contract.docx', sizeBytes: 100, fields, createdAt: '2026-10-01T00:00:00Z' },
  };
}

describe('#719 · предпросмотр и формирование договора при скрытых полях контрагента и нашей стороны', () => {
  let partyHiddenFields: Set<string>;
  let ourHiddenFields: Set<string>;

  const fullPartyData = {
    inn: '7701234567',
    bank_account: '40702810000000000001',
    legal_address: 'г. Москва, ул. Юридическая, 1',
    address: 'г. Якутск, ул. Фактическая, 2',
  };
  const fullOurData = {
    inn: '7700000000',
    bank_account: '40702810999999999999',
    legal_address: 'г. Москва, ул. Наша, 5',
    address: 'г. Якутск, ул. Другая, 9',
  };

  const strip = (data: Record<string, unknown>, hidden: Set<string>) =>
    Object.fromEntries(Object.entries(data).filter(([k]) => !hidden.has(k)));

  beforeEach(() => {
    vi.clearAllMocks();
    partyHiddenFields = new Set();
    ourHiddenFields = new Set();
    mocks.can.mockResolvedValue(true);
    mocks.isRecordAuditor.mockResolvedValue(false);
    mocks.getDocumentDefaults.mockResolvedValue({ ownPartyId: 50, vatRate: 20, city: 'Москва' });
    mocks.getTerms.mockResolvedValue({
      revision: 1, amount: 100_000, currency: 'RUB', contactId: null, notes: '', paymentTerms: '',
      plannedDueAt: null, actualCompletedAt: null, updatedAt: null,
    });
    mocks.query.mockResolvedValue({ rows: [] });
    mocks.getRecord.mockImplementation(async (id: number, viewer?: Viewer) => {
      if (id === 7) {
        return { id: 7, title: 'Договор', objectTypeKey: 'contract', counterpartyId: 3, data: { number: '1/26' }, assignees: [] };
      }
      if (id === 3) {
        return { id: 3, title: 'ООО «Ромашка»', objectTypeKey: 'counterparty', data: viewer ? strip(fullPartyData, partyHiddenFields) : fullPartyData };
      }
      if (id === 50) {
        return { id: 50, title: 'ООО «Наша»', objectTypeKey: 'counterparty', data: viewer ? strip(fullOurData, ourHiddenFields) : fullOurData };
      }
      return null;
    });
  });

  it('блокирует формирование и помечает {{party.requisites}} скрытым, если у member скрыт bank_account', async () => {
    partyHiddenFields = new Set(['bank_account']);
    mocks.getDocxTemplate.mockResolvedValue(templateWith([{ key: 'party.requisites', optional: false }]));

    const preview = await previewEdition(7, member, { templateId: 1 });
    expect(preview.canGenerate).toBe(false);
    expect(preview.fields[0]).toMatchObject({ key: 'party.requisites', state: 'hidden', value: null });
    expect(preview.hidden).toHaveLength(1);
    expect(preview.missing).toEqual([]);

    await expect(generateEdition(7, member, { templateId: 1, templateVersionId: 10 })).rejects.toMatchObject({ status: 422 });
    expect(mocks.fillTemplate).not.toHaveBeenCalled();
    expect(mocks.putFile).not.toHaveBeenCalled();
  });

  it('блокирует формирование и помечает {{party.legal_address}} скрытым без подмены на фактический address', async () => {
    partyHiddenFields = new Set(['legal_address']);
    mocks.getDocxTemplate.mockResolvedValue(templateWith([{ key: 'party.legal_address', optional: false }]));

    const preview = await previewEdition(7, member, { templateId: 1 });
    expect(preview.canGenerate).toBe(false);
    expect(preview.fields[0]).toMatchObject({ key: 'party.legal_address', state: 'hidden', value: null });
    expect(preview.hidden).toHaveLength(1);

    await expect(generateEdition(7, member, { templateId: 1, templateVersionId: 10 })).rejects.toMatchObject({ status: 422 });
    expect(mocks.fillTemplate).not.toHaveBeenCalled();
  });

  it('аналогично блокирует {{our.requisites}} и {{our.legal_address}} при скрытых полях нашей организации', async () => {
    ourHiddenFields = new Set(['bank_account', 'legal_address']);
    mocks.getDocxTemplate.mockResolvedValue(templateWith([
      { key: 'our.requisites', optional: false },
      { key: 'our.legal_address', optional: false },
    ]));

    const preview = await previewEdition(7, member, { templateId: 1 });
    expect(preview.canGenerate).toBe(false);
    expect(preview.fields.map((f) => [f.key, f.state, f.value])).toEqual([
      ['our.requisites', 'hidden', null],
      ['our.legal_address', 'hidden', null],
    ]);
    expect(preview.hidden).toHaveLength(2);
    await expect(generateEdition(7, member, { templateId: 1, templateVersionId: 10 })).rejects.toMatchObject({ status: 422 });
  });

  it('для необязательных {{party.requisites?}} и {{party.legal_address?}} не подставляет урезанные реквизиты или фактический адрес', async () => {
    partyHiddenFields = new Set(['bank_account', 'legal_address']);
    mocks.getDocxTemplate.mockResolvedValue(templateWith([
      { key: 'party.requisites', optional: true },
      { key: 'party.legal_address', optional: true },
    ]));

    const preview = await previewEdition(7, member, { templateId: 1 });
    expect(preview.fields.map((f) => [f.key, f.state, f.value])).toEqual([
      ['party.requisites', 'hidden', null],
      ['party.legal_address', 'hidden', null],
    ]);
  });
});
