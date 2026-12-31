import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PARTY_STATE_LABELS, partyStatePolicy } from '@avateam/shared';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  can: vi.fn(async () => true),
  createRecord: vi.fn(),
  getRecord: vi.fn(),
  isRecordAuditor: vi.fn(async () => false),
  updateRecord: vi.fn(),
  linkCreatedContract: vi.fn(),
  generateEdition: vi.fn(),
  previewEdition: vi.fn(),
  getDocxTemplate: vi.fn(),
  createDocxTemplate: vi.fn(),
  addTemplateVersion: vi.fn(),
}));

vi.mock('../../db.js', () => ({ pool: { query: mocks.query }, tx: vi.fn() }));
vi.mock('../../metamodel.js', () => ({
  accountId: vi.fn(async () => 1),
  accountTimezone: vi.fn(async () => 'Europe/Moscow'),
}));
vi.mock('../../permissions.js', () => ({ can: mocks.can }));
vi.mock('../../records.js', () => ({
  createRecord: mocks.createRecord,
  getRecord: mocks.getRecord,
  isRecordAuditor: mocks.isRecordAuditor,
  updateRecord: mocks.updateRecord,
}));
vi.mock('../../links.js', () => ({ linkCreatedContract: mocks.linkCreatedContract }));
vi.mock('../../document-workflows/templates/editions.js', () => ({
  generateEdition: mocks.generateEdition,
  previewEdition: mocks.previewEdition,
}));
vi.mock('../../document-workflows/templates/store.js', () => ({
  getDocxTemplate: mocks.getDocxTemplate,
  createDocxTemplate: mocks.createDocxTemplate,
  addTemplateVersion: mocks.addTemplateVersion,
}));

import { assertContractTemplateReady } from '../builtin-templates.js';
import { createContract, partyLookup, partyPatch } from '../create.js';

const INN = '7707083893';
const HEAD_KPP = '770701001';
const BRANCH_KPP = '540602001';
const owner = { userId: 7, role: 'owner' as const, isStaff: true };

const branchDaData = {
  value: 'ООО "РОМАШКА" (НОВОСИБИРСКИЙ ФИЛИАЛ)',
  data: {
    inn: INN,
    kpp: BRANCH_KPP,
    ogrn: '1027700132195',
    type: 'LEGAL',
    branch_type: 'BRANCH',
    name: {
      short_with_opf: 'ООО "РОМАШКА" (НОВОСИБИРСКИЙ ФИЛИАЛ)',
      full_with_opf: 'ОБЩЕСТВО С ОГРАНИЧЕННОЙ ОТВЕТСТВЕННОСТЬЮ "РОМАШКА" (НОВОСИБИРСКИЙ ФИЛИАЛ)',
    },
    address: { value: 'г Новосибирск, ул Ленина, д 1', unrestricted_value: '630000, г Новосибирск, ул Ленина, д 1' },
    management: { name: 'Сидоров Пётр Иванович', post: 'ДИРЕКТОР ФИЛИАЛА' },
    state: { status: 'ACTIVE' },
  },
};

let savedKey: string | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  savedKey = process.env.DADATA_API_KEY;
  process.env.DADATA_API_KEY = 'test-token';
  mocks.can.mockResolvedValue(true);
  mocks.isRecordAuditor.mockResolvedValue(false);
});

afterEach(() => {
  if (savedKey === undefined) delete process.env.DADATA_API_KEY;
  else process.env.DADATA_API_KEY = savedKey;
  vi.unstubAllGlobals();
});

describe('выключенный шаблон отклоняется ДО первой записи (#553)', () => {
  it('assertContractTemplateReady и createContract возвращают 409 и не создают контрагента и договор при повторах', async () => {
    mocks.query.mockResolvedValue({
      rows: [{ id: 15, name: 'Партнёрский договор', is_active: false }],
    });
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    await expect(assertContractTemplateReady('partner')).rejects.toMatchObject({
      status: 409,
      code: 'template_disabled',
    });

    // Две повторные попытки создать договор — ноль созданных карточек и ноль обращений к DaData.
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(createContract({ kind: 'partner', inn: INN, docDate: '2026-12-27' }, owner)).rejects.toMatchObject({
        status: 409,
        code: 'template_disabled',
      });
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(mocks.createRecord).not.toHaveBeenCalled();
    expect(mocks.updateRecord).not.toHaveBeenCalled();
    expect(mocks.linkCreatedContract).not.toHaveBeenCalled();
  });

  it('если шаблон выключили в окне гонки между проверкой и созданием — ensureContractTemplate всё равно останавливает до createRecord', async () => {
    // 1) assertContractTemplateReady: активен; 2) cardsByInn: нет карточки; 3) ensureContractTemplate -> existingTemplateState: уже выключен!
    mocks.query
      .mockResolvedValueOnce({ rows: [{ id: 15, name: 'Партнёрский договор', is_active: true }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: 15, name: 'Партнёрский договор', is_active: false }] });
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ suggestions: [{ ...branchDaData, data: { ...branchDaData.data, kpp: HEAD_KPP, branch_type: 'MAIN' } }] })));

    await expect(createContract({ kind: 'partner', inn: INN, docDate: '2026-12-27' }, owner)).rejects.toMatchObject({
      status: 409,
      code: 'template_disabled',
    });
    expect(mocks.createRecord).not.toHaveBeenCalled();
    expect(mocks.updateRecord).not.toHaveBeenCalled();
  });
});

describe('смена БИК очищает прежние название банка и корр. счёт (#552)', () => {
  const existingBankA = {
    inn: INN,
    bank_bik: '044525225',
    bank_name: 'ПАО СБЕРБАНК',
    bank_corr: '30101810400000000225',
    bank_account: '40702810000000000001',
  };
  const unverified = { found: null, state: null, warnings: [] };

  it('при смене БИК и недоступной DaData очищает bank_name и bank_corr банка А', () => {
    const patch = partyPatch(existingBankA, unverified, {
      bank_bik: '044525593',
      bank_account: '40702810000000000002',
    }, undefined);
    expect(patch).toEqual({
      bank_bik: '044525593',
      bank_account: '40702810000000000002',
      bank_name: '',
      bank_corr: '',
    });
  });

  it('при смене БИК на банк без корр. счёта заменяет bank_name и очищает прежний bank_corr', () => {
    const patch = partyPatch(existingBankA, unverified, {
      bank_bik: '044525999',
      bank_name: 'АО «НОВЫЙ БАНК»',
      bank_account: '40702810000000000002',
    }, undefined);
    expect(patch).toEqual({
      bank_bik: '044525999',
      bank_name: 'АО «НОВЫЙ БАНК»',
      bank_account: '40702810000000000002',
      bank_corr: '',
    });
  });

  it('если БИК не менялся (тот же банк), при недоступной DaData прежние bank_name и bank_corr сохраняются', () => {
    const patch = partyPatch(existingBankA, unverified, {
      bank_bik: '044525225',
      bank_account: '40702810000000000009',
    }, undefined);
    expect(patch).toEqual({ bank_account: '40702810000000000009' });
    expect(patch).not.toHaveProperty('bank_name');
    expect(patch).not.toHaveProperty('bank_corr');
  });

  it('createContract при смене БИК без DaData записывает очистку bank_name/bank_corr в карточку контрагента', async () => {
    delete process.env.DADATA_API_KEY;
    mocks.getRecord
      .mockResolvedValueOnce({ id: 50, title: 'ООО «Тест»', objectTypeKey: 'counterparty', data: existingBankA })
      .mockResolvedValueOnce({ id: 900, title: 'Партнёрский договор — ООО «Тест»', objectTypeKey: 'contract', data: { number: '01/12-26/РФ' }, statusName: 'Черновик' });
    mocks.query
      .mockResolvedValueOnce({ rows: [{ id: 15, name: 'Партнёрский договор', is_active: true }] }) // assertContractTemplateReady
      .mockResolvedValueOnce({ rows: [{ id: 15, name: 'Партнёрский договор', is_active: true }] }) // ensureContractTemplate -> existingTemplateState
      .mockResolvedValueOnce({ rows: [{ sha: 'same' }] }) // lastBuiltinSha (будет отличаться, addTemplateVersion замокан)
      .mockResolvedValueOnce({ rows: [{ name: 'Договор.docx' }] }) // documentOf
      .mockResolvedValueOnce({ rows: [{ account: '40702810000000000002', bik: '044525593' }] }); // partyHasBank
    mocks.getDocxTemplate.mockResolvedValue({
      id: 15, name: 'Партнёрский договор', isActive: true,
      current: { id: 101, version: 1, filename: 'partner.docx', sizeBytes: 100, fields: [], createdAt: '2026-01-01T00:00:00Z' },
    });
    mocks.createRecord.mockResolvedValue({ id: 900, title: 'Партнёрский договор — ООО «Тест»', objectTypeKey: 'contract', data: {} });
    mocks.previewEdition.mockResolvedValue({ canGenerate: true, templateVersionId: 101, missing: [], hidden: [] });
    mocks.generateEdition.mockResolvedValue({ documentId: 1, attachmentId: 77, contractTemplate: { version: 1, sha256: 'a'.repeat(64), edition: 1, templateId: 15, versionId: 101, documentSha256: 'b'.repeat(64), generatedAt: '2026-12-27T00:00:00Z' } });

    const res = await createContract({
      kind: 'partner',
      counterpartyId: 50,
      docDate: '2026-12-27',
      bankBik: '044525593',
      bankAccount: '40702810000000000002',
      confirmUnverified: true,
    }, owner);

    expect(mocks.updateRecord).toHaveBeenCalledWith(50, {
      data: {
        bank_bik: '044525593',
        bank_account: '40702810000000000002',
        bank_name: '',
        bank_corr: '',
      },
    }, owner.userId);
    expect(res.warnings.join(' ')).toContain('Банк по БИК не проверен');
  });
});

describe('карточка филиала в форме договора (#551)', () => {
  it('partyLookup с counterpartyId запрашивает DaData по КПП филиала (без branch_type MAIN) и возвращает savedSigner карточки', async () => {
    const savedSigner = 'Директора филиала Сидорова Петра Ивановича, действующего на основании доверенности № 5';
    mocks.getRecord.mockResolvedValueOnce({
      id: 50,
      title: 'ООО «Ромашка» (филиал)',
      objectTypeKey: 'counterparty',
      data: { inn: INN, kpp: BRANCH_KPP, signer: savedSigner },
    });
    const fetchMock = vi.fn(async () => Response.json({ suggestions: [branchDaData] }));
    vi.stubGlobal('fetch', fetchMock);

    const list = await partyLookup(INN, undefined, owner, 50);

    const body = JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body).toMatchObject({ query: INN, kpp: BRANCH_KPP });
    expect(body).not.toHaveProperty('branch_type');
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      kpp: BRANCH_KPP,
      branch: 'branch',
      address: '630000, г Новосибирск, ул Ленина, д 1',
      ceoName: 'Сидоров Пётр Иванович',
      savedSigner,
    });
  });

  it('partyPatch сохраняет подписанта филиала из карточки, если пользователь не менял поле вручную', () => {
    const savedSigner = 'Директора филиала Сидорова Петра Ивановича, действующего на основании доверенности № 5';
    const patch = partyPatch(
      { inn: INN, kpp: BRANCH_KPP, signer: savedSigner },
      {
        found: {
          raw: branchDaData,
          party: {
            shortName: 'ООО «РОМАШКА» (НОВОСИБИРСКИЙ ФИЛИАЛ)',
            fullName: 'Общество с ограниченной ответственностью «РОМАШКА» (НОВОСИБИРСКИЙ ФИЛИАЛ)',
            inn: INN, kpp: BRANCH_KPP, ogrn: '1027700132195',
            address: '630000, г Новосибирск, ул Ленина, д 1',
            ceoName: 'Сидоров Пётр Иванович', ceoPost: 'Директор филиала',
            signerSuggestion: 'Директора филиала Сидорова Петра Ивановича, действующего на основании Устава',
            kind: 'legal', branch: 'branch', state: 'ACTIVE',
            stateLabel: PARTY_STATE_LABELS.ACTIVE, active: true, policy: partyStatePolicy('ACTIVE'),
          },
        },
        state: 'ACTIVE',
        warnings: [],
      },
      {},
      undefined,
    );

    expect(patch).not.toHaveProperty('signer');
  });

  it('невалидный КПП в существующей карточке (data.kpp = 77360100) игнорируется в partyLookup и createContract', async () => {
    const mainDaData = {
      ...branchDaData,
      value: 'ООО "РОМАШКА"',
      data: {
        ...branchDaData.data,
        kpp: HEAD_KPP,
        branch_type: 'MAIN',
      },
    };
    const cardWithBadKpp = {
      id: 50,
      title: 'ООО «Ромашка»',
      objectTypeKey: 'counterparty',
      data: { inn: INN, kpp: '77360100' },
    };
    const fetchMock = vi.fn(async () => Response.json({ suggestions: [mainDaData] }));
    vi.stubGlobal('fetch', fetchMock);

    // 1. partyLookup с counterpartyId: битый КПП карточки отбрасывается, запрос идёт по ИНН без kpp.
    mocks.getRecord.mockResolvedValueOnce(cardWithBadKpp);
    const lookupRes = await partyLookup(INN, undefined, owner, 50);
    expect(lookupRes).toHaveLength(1);
    expect(lookupRes[0]!.kpp).toBe(HEAD_KPP);
    const lookupBody = JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(lookupBody).toMatchObject({ query: INN, branch_type: 'MAIN' });
    expect(lookupBody).not.toHaveProperty('kpp');

    // 2. createContract с counterpartyId: resolveCard отбрасывает битый КПП и создание проходит успешно.
    mocks.getRecord
      .mockResolvedValueOnce(cardWithBadKpp)
      .mockResolvedValueOnce({ id: 901, title: 'Партнёрский договор — ООО «Ромашка»', objectTypeKey: 'contract', data: { number: '01/12-26/РФ' }, statusName: 'Черновик' });
    mocks.query
      .mockResolvedValueOnce({ rows: [{ id: 15, name: 'Партнёрский договор', is_active: true }] }) // assertContractTemplateReady
      .mockResolvedValueOnce({ rows: [{ id: 15, name: 'Партнёрский договор', is_active: true }] }) // ensureContractTemplate -> existingTemplateState
      .mockResolvedValueOnce({ rows: [{ sha: 'same' }] }) // lastBuiltinSha
      .mockResolvedValueOnce({ rows: [{ name: 'Договор.docx' }] }) // documentOf
      .mockResolvedValueOnce({ rows: [{ account: '', bik: '' }] }); // partyHasBank
    mocks.getDocxTemplate.mockResolvedValue({
      id: 15, name: 'Партнёрский договор', isActive: true,
      current: { id: 101, version: 1, filename: 'partner.docx', sizeBytes: 100, fields: [], createdAt: '2026-01-01T00:00:00Z' },
    });
    mocks.createRecord.mockResolvedValue({ id: 901, title: 'Партнёрский договор — ООО «Ромашка»', objectTypeKey: 'contract', data: {} });
    mocks.previewEdition.mockResolvedValue({ canGenerate: true, templateVersionId: 101, missing: [], hidden: [] });
    mocks.generateEdition.mockResolvedValue({ documentId: 1, attachmentId: 77, contractTemplate: { version: 1, sha256: 'a'.repeat(64), edition: 1, templateId: 15, versionId: 101, documentSha256: 'b'.repeat(64), generatedAt: '2026-12-27T00:00:00Z' } });

    const createdById = await createContract({ kind: 'partner', counterpartyId: 50, docDate: '2026-12-27' }, owner);
    expect(createdById.contract.id).toBe(901);
    const createByIdBody = JSON.parse(String((fetchMock.mock.calls[1] as unknown as [string, RequestInit])[1].body));
    expect(createByIdBody).toMatchObject({ query: INN, branch_type: 'MAIN' });
    expect(createByIdBody).not.toHaveProperty('kpp');

    // 3. createContract только по inn (вторая ветка resolveCard через cardsByInn): битый КПП также отбрасывается.
    mocks.getRecord
      .mockResolvedValueOnce(cardWithBadKpp)
      .mockResolvedValueOnce({ id: 902, title: 'Партнёрский договор — ООО «Ромашка»', objectTypeKey: 'contract', data: { number: '02/12-26/РФ' }, statusName: 'Черновик' });
    mocks.query
      .mockResolvedValueOnce({ rows: [{ id: 15, name: 'Партнёрский договор', is_active: true }] }) // assertContractTemplateReady
      .mockResolvedValueOnce({ rows: [{ id: 50 }] }) // cardsByInn
      .mockResolvedValueOnce({ rows: [{ id: 15, name: 'Партнёрский договор', is_active: true }] }) // ensureContractTemplate -> existingTemplateState
      .mockResolvedValueOnce({ rows: [{ sha: 'same' }] }) // lastBuiltinSha
      .mockResolvedValueOnce({ rows: [{ name: 'Договор.docx' }] }) // documentOf
      .mockResolvedValueOnce({ rows: [{ account: '', bik: '' }] }); // partyHasBank
    mocks.createRecord.mockResolvedValue({ id: 902, title: 'Партнёрский договор — ООО «Ромашка»', objectTypeKey: 'contract', data: {} });

    const createdByInn = await createContract({ kind: 'partner', inn: INN, docDate: '2026-12-27' }, owner);
    expect(createdByInn.contract.id).toBe(902);
    const createByInnBody = JSON.parse(String((fetchMock.mock.calls[2] as unknown as [string, RequestInit])[1].body));
    expect(createByInnBody).toMatchObject({ query: INN, branch_type: 'MAIN' });
    expect(createByInnBody).not.toHaveProperty('kpp');
  });
});
