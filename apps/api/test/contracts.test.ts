import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONTRACT_STUB_WARNING, CONTRACT_VENDOR_DEFAULTS, HISTORICAL_STATUS } from '@avateam/shared';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { createRecord, type Viewer } from '../src/records.js';
import { readStored } from '../src/files/storage.js';
import { docxContent } from '../src/document-workflows/templates/docx/text.js';
import { generateEdition } from '../src/document-workflows/templates/editions.js';
import { addTemplateVersion, getDocxTemplate, listDocxTemplates, templateVersionBytes, updateTemplateSettings } from '../src/document-workflows/templates/store.js';
import { DEFAULT_NUMBER_RULE } from '../src/document-workflows/templates/numbering.js';
import PizZip from 'pizzip';
import { createContract, contractFormInfo } from '../src/contracts/create.js';
import { ensureContractTemplate } from '../src/contracts/builtin-templates.js';
import { listContracts } from '../src/contracts/list.js';
import { previewContractNumber, registerContract } from '../src/contracts/register.js';
import { findTool } from '../src/mcp/tools.js';
import { DEFAULT_KEY_TOOLS, keyToolGroup, READ_ONLY_KEY_TOOLS } from '../src/mcp/key-policy.js';
import { validInnFrom } from './inn-fixture.js';
import { TEST_DUE_AT, testActorId } from './task-fixture.js';

/**
 * Типовые договоры на живой базе: номер из реестра (формат, сквозной счёт,
 * отсутствие повторов при одновременном создании), создание договора по ИНН
 * с проверкой статуса организации, готовый .docx без незаполненных полей,
 * реестр с фильтрами и те же действия через MCP.
 *
 * DaData подменена: тесты не тратят чужой лимит и не зависят от сети. Годы
 * договоров — 2090-е: счётчики этих лет никто больше не трогает, и
 * исторические № 01 и № 02 за 2026 год (миграция 0287) тестам не мешают.
 */
/*
 * «Наша сторона» — настройка на весь аккаунт, и её же меняет соседний
 * contract-templates.test.ts, идущий параллельно по той же базе. Писать её
 * отсюда — значит ронять его (и наоборот), поэтому настройку подменяем в
 * процессе: наша сторона не выбрана, город не задан — проверяем реквизиты
 * вендора по умолчанию (shared/contracts.ts).
 */
vi.mock('../src/document-workflows/templates/settings.js', async (original) => ({
  ...(await original<typeof import('../src/document-workflows/templates/settings.js')>()),
  getDocumentDefaults: async () => ({ ownPartyId: null, vatRate: undefined, city: '' }),
}));

const SLOW = { timeout: 60000 };
const MARK = `CTR${Date.now()}`;
const YEARS = [2091, 2092, 2093, 2094, 2095, 2096, 2097, 2098];
const stamp = String(Date.now() % 100_000_000).padStart(8, '0');
const innOf = (n: number): string => validInnFrom(`7${stamp}`.slice(0, 8) + String(n));

let owner: Viewer;
let client: Viewer;
let deal = 0;
let savedKey: string | undefined;
const records: number[] = [];
/** Версии шаблона, которые завёл тест: удаляются в уборке после документов, что на них ссылаются. */
const extraVersions: number[] = [];

type State = 'ACTIVE' | 'LIQUIDATING' | 'LIQUIDATED' | 'BANKRUPT' | 'REORGANIZING';

function partyResponse(inn: string, name: string, state: State) {
  return { suggestions: [{ value: `ООО "${name}"`, data: {
    inn, kpp: '770101001', ogrn: '1027700132195', type: 'LEGAL', branch_type: 'MAIN',
    name: { short_with_opf: `ООО "${name}"`, full_with_opf: `ОБЩЕСТВО С ОГРАНИЧЕННОЙ ОТВЕТСТВЕННОСТЬЮ "${name}"` },
    address: { value: 'г Москва, ул Тверская, д 1', unrestricted_value: '125009, г Москва, ул Тверская, д 1' },
    management: { name: 'Смирнов Дмитрий Алексеевич', post: 'ГЕНЕРАЛЬНЫЙ ДИРЕКТОР' },
    state: { status: state },
  } }] };
}

const BANK_RESPONSE = { suggestions: [{ value: 'АО «АЛЬФА-БАНК»', data: {
  bic: '044525593', correspondent_account: '30101810200000000593', payment_city: 'г. Москва',
  name: { payment: 'АО "АЛЬФА-БАНК"' }, address: { value: 'г Москва, ул Каланчевская, д 27' }, state: { status: 'ACTIVE' },
} }] };

/** DaData отвечает по адресу запроса: организация — по ИНН из тела, банк — по БИК. */
function mockDadata(parties: Record<string, ReturnType<typeof partyResponse>>): ReturnType<typeof vi.fn> {
  const mock = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as { query?: string };
    const payload = String(url).endsWith('findById/bank') ? (body.query === '044525593' ? BANK_RESPONSE : { suggestions: [] })
      : parties[body.query ?? ''] ?? { suggestions: [] };
    return new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}

async function partiesWithInn(inn: string): Promise<number[]> {
  return (await pool.query(`SELECT r.id FROM records r JOIN object_types ot ON ot.id = r.object_type_id
    WHERE ot.key = 'counterparty' AND r.data->>'inn' = $1`, [inn])).rows.map((r) => Number(r.id));
}

async function textOf(attachmentId: number): Promise<string> {
  const key = (await pool.query('SELECT storage_key FROM record_attachments WHERE id = $1', [attachmentId])).rows[0].storage_key;
  return docxContent(await readStored(key)).blocks.map((b) => b.text).join('\n');
}

beforeAll(async () => {
  await cleanup();
  const actor = await testActorId();
  owner = { userId: actor, role: 'owner', isStaff: true };
  client = { userId: actor, role: 'member', isStaff: false };
  deal = (await createRecord({ objectTypeKey: 'deal', title: `${MARK} сделка`, data: { next_action: 'Подписать договор' }, assigneeIds: [actor], dueAt: TEST_DUE_AT }, actor)).id;
});

/** Реестр и счётчики 2090-х и всё, что тест завёл. Зовётся и до прогона: упавший раньше прогон не должен ломать следующий. */
async function cleanup(): Promise<void> {
  const ids = (await pool.query('SELECT record_id FROM contract_register WHERE year = ANY($1::int[]) AND record_id IS NOT NULL', [YEARS]))
    .rows.map((r) => Number(r.record_id));
  await pool.query('DELETE FROM contract_register WHERE year = ANY($1::int[])', [YEARS]);
  await pool.query(`DELETE FROM document_number_counters WHERE series LIKE 'contract:%' AND year = ANY($1::int[])`, [YEARS]);
  const all = [...new Set([...ids, ...records, deal].filter(Boolean))];
  await pool.query('DELETE FROM documents WHERE record_id = ANY($1::bigint[])', [all]);
  await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [all]);
  await pool.query('DELETE FROM records WHERE title LIKE $1', [`%${MARK}%`]);
  if (extraVersions.length) {
    await pool.query('DELETE FROM document_template_versions WHERE id = ANY($1::bigint[]) AND id NOT IN (SELECT current_version_id FROM document_templates WHERE current_version_id IS NOT NULL)', [extraVersions]);
  }
}

afterAll(async () => {
  try {
    await cleanup();
  } catch {
    /* уборка не должна валить прогон */
  }
});

beforeEach(() => {
  savedKey = process.env.DADATA_API_KEY;
  process.env.DADATA_API_KEY = 'test-token';
  // По умолчанию сети нет вовсе: тест, забывший подменить DaData, упадёт, а не уйдёт в интернет.
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('сеть в тестах закрыта'); }));
});

afterEach(() => {
  if (savedKey === undefined) delete process.env.DADATA_API_KEY; else process.env.DADATA_API_KEY = savedKey;
  vi.unstubAllGlobals();
});

describe('проверки договора до записи', () => {
  it('сравнивает окончание с выданной или вычисленной датой', async () => {
    for (const docDate of ['2030-01-01', undefined]) {
      await expect(createContract({ kind: 'partner', inn: innOf(1), docDate, validUntil: '2000-12-31' }, owner))
        .rejects.toMatchObject({ status: 400, message: expect.stringContaining('раньше даты договора') });
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('две попытки наблюдателя не создают обе карточки', SLOW, async () => {
    const params = [deal, owner.userId];
    await pool.query("UPDATE record_assignees SET role='auditor' WHERE record_id=$1 AND user_id=$2", params);
    try {
      const title = `${MARK} наблюдатель`;
      const inn = innOf(8);
      vi.mocked(fetch).mockImplementation(async () => Response.json(partyResponse(inn, title, 'ACTIVE')));
      for (let i = 0; i < 2; i++) {
        await expect(createContract({ kind: 'partner', inn, dealId: deal }, owner)).rejects.toMatchObject({ status: 403 });
      }
      expect(fetch).not.toHaveBeenCalled();
      expect((await pool.query('SELECT id FROM records WHERE title LIKE $1', [`%${title}%`])).rows).toHaveLength(0);
    } finally {
      await pool.query("UPDATE record_assignees SET role='assignee' WHERE record_id=$1 AND user_id=$2", params);
    }
  });
});

describe('номер договора из реестра', () => {
  async function blankContract(n: number): Promise<number> {
    const id = (await createRecord({ objectTypeKey: 'contract', title: `${MARK} пустой ${n}`, data: {}, assigneeIds: [owner.userId] }, owner.userId)).id;
    records.push(id);
    return id;
  }

  it('одновременные регистрации получают разные номера подряд, без пропусков и повторов', SLOW, async () => {
    const ids = await Promise.all(Array.from({ length: 12 }, (_, i) => blankContract(i)));
    const issued = await Promise.all(ids.map((recordId) => registerContract({ kind: 'partner', recordId, docDate: '2091-03-15',
      partyTitle: null, partyInn: null, userId: owner.userId })));
    const numbers = issued.map((r) => r.number);
    expect(new Set(numbers).size).toBe(12);
    expect(issued.map((r) => r.seq).sort((a, b) => a - b)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
    for (const number of numbers) expect(number).toMatch(/^\d{2}\/03-91\/РФ$/);
    expect(numbers).toContain('01/03-91/РФ');
    expect(numbers).toContain('12/03-91/РФ');
  });

  it('повторная регистрация той же карточки возвращает прежний номер — и при одновременных запросах', SLOW, async () => {
    const recordId = await blankContract(100);
    const input = { kind: 'partner' as const, recordId, docDate: '2091-04-01', partyTitle: null, partyInn: null, userId: owner.userId };
    const twice = await Promise.all([registerContract(input), registerContract(input), registerContract(input)]);
    expect(new Set(twice.map((r) => r.number)).size).toBe(1);
    expect(twice.filter((r) => r.created)).toHaveLength(1);
    expect(twice[0]!.number).toBe('13/04-91/РФ');
  });

  it('счёт сквозной в пределах года: месяц в номере меняется, порядковый продолжается; новый год — с 01', SLOW, async () => {
    const [a, b] = [await blankContract(200), await blankContract(201)];
    const base = { kind: 'partner' as const, partyTitle: null, partyInn: null, userId: owner.userId };
    expect((await registerContract({ ...base, recordId: a, docDate: '2091-11-28' })).number).toBe('14/11-91/РФ');
    expect((await registerContract({ ...base, recordId: b, docDate: '2092-01-10' })).number).toBe('01/01-92/РФ');
  });

  it('исторические номера без карточки учитываются: после 01 и 02 следующий — 03', SLOW, async () => {
    const acc = await accountId();
    await pool.query(`INSERT INTO contract_register (account_id, kind, year, seq, number, doc_date, party_title, historical)
      VALUES ($1, 'partner', 2093, 1, $2, '2093-06-19', 'ООО «Партнёр-1»', true), ($1, 'partner', 2093, 2, $3, '2093-07-06', 'ООО «Партнёр-2»', true)`,
    [acc, `${MARK}-01`, `${MARK}-02/07-93/РФ`]);
    expect(await previewContractNumber('partner', '2093-11-28')).toBe('03/11-93/РФ');
    const recordId = await blankContract(300);
    const issued = await registerContract({ kind: 'partner', recordId, docDate: '2093-11-28', partyTitle: null, partyInn: null, userId: owner.userId });
    expect(issued.number).toBe('03/11-93/РФ');
    expect(await previewContractNumber('partner', '2093-12-01')).toBe('04/12-93/РФ');
  });

  it('у NDA своя последовательность и формат подписанного образца NN-MM/YYYY', SLOW, async () => {
    const recordId = await blankContract(400);
    const issued = await registerContract({ kind: 'nda', recordId, docDate: '2093-11-28', partyTitle: null, partyInn: null, userId: owner.userId });
    expect(issued.number).toBe('01-11/2093');
  });

  it('показывает родительскую сделку и остальные связи без повторов', SLOW, async () => {
    const recordId = await blankContract(420);
    await pool.query('UPDATE records SET parent_id=$1 WHERE id=$2', [deal, recordId]);
    const issued = await registerContract({ kind: 'partner', recordId, docDate: '2098-04-15', partyTitle: null, partyInn: null, userId: owner.userId });
    const read = async () => (await listContracts({ q: issued.number, limit: 10, offset: 0 }, owner)).rows[0]!;
    expect(await read()).toMatchObject({ deal: { id: deal }, deals: [{ id: deal }] });
    const other = (await createRecord({ objectTypeKey: 'deal', title: `${MARK} дополнительная`, data: { next_action: 'Ответить' }, assigneeIds: [owner.userId], dueAt: TEST_DUE_AT }, owner.userId)).id;
    records.push(other);
    await pool.query("INSERT INTO record_links(from_id,to_id,kind) VALUES($1,$2,'rel'),($3,$1,'rel')", [recordId, deal, other]);
    expect((await read()).deals?.map(item => item.id)).toEqual([deal, other]);
  });

  it('база не примет повтор номера, даже если приложение ошибётся', SLOW, async () => {
    const acc = await accountId();
    await expect(pool.query(`INSERT INTO contract_register (account_id, kind, year, seq, number, doc_date)
      VALUES ($1, 'partner', 2093, 99, '03/11-93/РФ', '2093-11-29')`, [acc])).rejects.toMatchObject({ code: '23505' });
    await expect(pool.query(`INSERT INTO contract_register (account_id, kind, year, seq, number, doc_date)
      VALUES ($1, 'partner', 2093, 3, $2, '2093-11-29')`, [acc, `${MARK}-другой`])).rejects.toMatchObject({ code: '23505' });
  });
});

describe('создание договора по ИНН', () => {
  const activeInn = innOf(1);
  const liquidatedInn = innOf(2);
  const liquidatingInn = innOf(3);
  let created: Awaited<ReturnType<typeof createContract>>;

  it('действующая организация: контрагент заведён из ЕГРЮЛ, договор с номером, .docx без пустых полей', SLOW, async () => {
    mockDadata({ [activeInn]: partyResponse(activeInn, `${MARK} РОМАШКА`, 'ACTIVE') });
    created = await createContract({ kind: 'partner', inn: activeInn, dealId: deal, docDate: '2094-11-28',
      bankBik: '044525593', bankAccount: '40702810000000000001' }, owner);

    expect(created.contract.number).toBe('01/11-94/РФ');
    expect(created.party).toEqual({ state: 'ACTIVE', stateLabel: 'Действующая', active: true, verified: true });
    expect(created.counterparty.created).toBe(true);
    expect(created.missing).toEqual([]);
    expect(created.warnings).toEqual([]);
    expect(created.document?.downloadUrl).toBe(`/api/attachments/${created.document!.attachmentId}/download`);

    const party = (await pool.query('SELECT title, data FROM records WHERE id = $1', [created.counterparty.id])).rows[0];
    expect(party.title).toBe(`ООО «${MARK} РОМАШКА»`);
    expect(party.data).toMatchObject({
      inn: activeInn, kpp: '770101001', ogrn: '1027700132195', party_status: 'Действующая',
      legal_name: `Общество с ограниченной ответственностью «${MARK} РОМАШКА»`, ceo: 'Смирнов Дмитрий Алексеевич', ceo_post: 'Генеральный директор',
      signer: 'Генерального директора Смирнова Дмитрия Алексеевича, действующего на основании Устава',
      bank_bik: '044525593', bank_name: 'АО "АЛЬФА-БАНК"', bank_corr: '30101810200000000593', bank_account: '40702810000000000001',
    });

    const text = await textOf(created.document!.attachmentId);
    expect(text).toContain('о продвижении и продажах продуктов № 01/11-94/РФ');
    expect(text).toContain('«28» ноября 2094 г.');
    expect(text).toContain(`г. ${CONTRACT_VENDOR_DEFAULTS.city}`);
    expect(text).toContain(`${CONTRACT_VENDOR_DEFAULTS.data.legal_name} (${CONTRACT_VENDOR_DEFAULTS.title}), именуемое в дальнейшем «Вендор», `
      + `в лице ${CONTRACT_VENDOR_DEFAULTS.data.signer}, с одной стороны, и`);
    expect(text).toContain(`Общество с ограниченной ответственностью «${MARK} РОМАШКА» (ООО «${MARK} РОМАШКА»), именуемое в дальнейшем «Партнёр», `
      + 'в лице Генерального директора Смирнова Дмитрия Алексеевича, действующего на основании Устава, с другой стороны');
    expect(text).toContain(`ИНН ${activeInn} КПП 770101001`);
    expect(text).toContain('Р/с 40702810000000000001');
    expect(text).toContain('БИК 044525593');
    expect(text).toContain(`ИНН ${CONTRACT_VENDOR_DEFAULTS.data.inn} КПП ${CONTRACT_VENDOR_DEFAULTS.data.kpp}`);
    expect(text).toContain('/Смирнов Д.А./');
    expect(text).toContain('/Иванов И.И./');
    // Условия договора не тронуты, незаполненных полей нет.
    expect(text).toContain('1.1. Настоящее Соглашение определяет общие принципы сотрудничества Вендора и Партнёра');
    expect(text).not.toMatch(/[{}]/);
  });

  it('договор виден в реестре: вид, статус карточки, контрагент и сделка; фильтры по виду, статусу и поиск', SLOW, async () => {
    const page = await listContracts({ q: '01/11-94', limit: 50, offset: 0 }, owner);
    expect(page.rows).toHaveLength(1);
    expect(page.rows[0]).toMatchObject({
      kind: 'partner', kindLabel: 'Партнёрский договор', number: '01/11-94/РФ', docDate: '2094-11-28', recordId: created.contract.id,
      party: { id: created.counterparty.id, title: `ООО «${MARK} РОМАШКА»`, inn: activeInn },
      deal: { id: deal, title: `${MARK} сделка` }, historical: false, attachmentId: created.document!.attachmentId,
    });
    expect(page.rows[0]!.statusName).toBe(created.contract.statusName);
    expect(page.statuses.map((s) => s.key)).toContain(HISTORICAL_STATUS.key);

    const status = page.rows[0]!.statusKey;
    expect((await listContracts({ kind: 'partner', status, q: activeInn, limit: 50, offset: 0 }, owner)).total).toBe(1);
    expect((await listContracts({ kind: 'nda', q: activeInn, limit: 50, offset: 0 }, owner)).total).toBe(0);
    expect((await listContracts({ status: `${status}-нет`, q: activeInn, limit: 50, offset: 0 }, owner)).total).toBe(0);
    const historical = await listContracts({ status: HISTORICAL_STATUS.key, q: MARK, limit: 50, offset: 0 }, owner);
    expect(historical.rows.map((r) => r.statusName)).toEqual([HISTORICAL_STATUS.name, HISTORICAL_STATUS.name]);
    expect(historical.rows.every((r) => r.recordId === null && r.historical)).toBe(true);
  });

  it('реестр помнит редакцию шаблона: версия, sha256 шаблона и файла, номер редакции — в ответе, в реестре и в базе', SLOW, async () => {
    const template = created.document!.template!;
    const stored = (await pool.query(`SELECT v.id, v.version, v.sha256, t.id AS template_id, t.system_key
      FROM document_template_versions v JOIN document_templates t ON t.id = v.template_id
      WHERE v.id = (SELECT template_version_id FROM documents WHERE id = $1)`, [created.document!.documentId])).rows[0];
    expect(stored.system_key).toBe('partner');
    expect(template).toMatchObject({ templateId: Number(stored.template_id), versionId: Number(stored.id), version: Number(stored.version),
      sha256: stored.sha256, edition: 1 });
    expect(template.sha256).toMatch(/^[0-9a-f]{64}$/);
    const generated = (await pool.query('SELECT sha256 FROM record_attachments WHERE id = $1', [created.document!.attachmentId])).rows[0];
    expect(template.documentSha256).toBe(generated.sha256);

    const row = (await pool.query(`SELECT template_id, template_version_id, template_version, template_sha256, edition, document_sha256,
      generated_at, jsonb_array_length(template_history) AS n FROM contract_register WHERE record_id = $1`, [created.contract.id])).rows[0];
    expect(row).toMatchObject({ template_id: template.templateId, template_version_id: template.versionId,
      template_version: template.version, template_sha256: template.sha256, edition: 1, document_sha256: template.documentSha256, n: 1 });
    expect(row.generated_at).toBeInstanceOf(Date);

    const listed = (await listContracts({ q: '01/11-94', limit: 50, offset: 0 }, owner)).rows[0]!;
    expect(listed.template).toEqual(template);
    expect(listed.templateHistory).toEqual([template]);
  });

  it('второй договор тому же контрагенту берёт его карточку и следующий номер; «Сформировать заново» номер не меняет', SLOW, async () => {
    mockDadata({ [activeInn]: partyResponse(activeInn, `${MARK} РОМАШКА`, 'ACTIVE') });
    const second = await createContract({ kind: 'partner', inn: activeInn, docDate: '2094-12-01' }, owner);
    expect(second.counterparty).toMatchObject({ id: created.counterparty.id, created: false });
    expect(second.contract.number).toBe('02/12-94/РФ');
    expect(await partiesWithInn(activeInn)).toHaveLength(1);

    const template = (await pool.query(`SELECT id FROM document_templates WHERE system_key = 'partner'`)).rows[0];
    const current = (await getDocxTemplate(Number(template.id)))!.current!;
    const again = await generateEdition(second.contract.id, owner, { templateId: Number(template.id), templateVersionId: current.id,
      docDate: '2094-12-05', supersedesId: second.document!.documentId, contactId: null });
    expect(again.edition).toBe(2);
    expect(await textOf(again.attachmentId)).toContain('№ 02/12-94/РФ');
    expect(Number((await pool.query('SELECT count(*) AS n FROM contract_register WHERE record_id = $1', [second.contract.id])).rows[0].n)).toBe(1);
    // Та же версия шаблона: редакция 2, запись в истории добавилась, версия и sha256 прежние.
    expect(again.contractTemplate).toMatchObject({ edition: 2, version: current.version, versionId: current.id });
    const same = (await listContracts({ q: second.contract.number!, limit: 10, offset: 0 }, owner)).rows[0]!;
    expect(same.templateHistory.map((t) => [t.edition, t.version])).toEqual([[1, current.version], [2, current.version]]);
  });

  it('«Сформировать заново» после новой версии шаблона записывает новую версию, а прежняя остаётся в истории', SLOW, async () => {
    mockDadata({ [activeInn]: partyResponse(activeInn, `${MARK} РОМАШКА`, 'ACTIVE') });
    const third = await createContract({ kind: 'partner', inn: activeInn, docDate: '2093-06-10' }, owner);
    const first = third.document!.template!;
    const templateId = first.templateId!;
    // Новая версия шаблона: тот же текст и лишняя часть в архиве — другой файл, другой sha256.
    const zip = new PizZip(await templateVersionBytes(first.versionId!));
    zip.file('docProps/revision-note.txt', `v2 ${MARK}`);
    const v2 = (await addTemplateVersion(templateId, zip.generate({ type: 'nodebuffer' }), 'partner-v2.docx', owner.userId)).current!;
    try {
      expect(v2.version).toBe(first.version + 1);
      const again = await generateEdition(third.contract.id, owner, { templateId, templateVersionId: v2.id, docDate: '2093-06-10',
        supersedesId: third.document!.documentId, contactId: null });
      expect(again.edition).toBe(2);
      expect(again.contractTemplate).toMatchObject({ templateId, versionId: v2.id, version: first.version + 1, edition: 2 });
      expect(again.contractTemplate!.sha256).not.toBe(first.sha256);
      expect(await textOf(again.attachmentId)).toContain(`№ ${third.contract.number}`);

      const row = (await listContracts({ q: third.contract.number!, limit: 10, offset: 0 }, owner)).rows[0]!;
      // Последнее формирование — по v2; первое остаётся в истории неизменным.
      expect(row.template).toMatchObject({ version: first.version + 1, sha256: again.contractTemplate!.sha256, edition: 2 });
      expect(row.templateHistory).toHaveLength(2);
      expect(row.templateHistory[0]).toEqual(first);
      expect(row.templateHistory[1]).toEqual(row.template);
      expect(row.number).toBe(third.contract.number);
    } finally {
      // Шаблон общий на аккаунт: возвращаем текущей прежнюю версию. Саму версию v2 удалит уборка после документов.
      await pool.query('UPDATE document_templates SET current_version_id = $2 WHERE id = $1', [templateId, first.versionId]);
      extraVersions.push(v2.id);
    }
  });

  it('ликвидированная организация: договор не создаётся ни при каких подтверждениях, следов не остаётся', SLOW, async () => {
    mockDadata({ [liquidatedInn]: partyResponse(liquidatedInn, `${MARK} ЛИКВИДИРОВАНА`, 'LIQUIDATED') });
    const before = Number((await pool.query('SELECT count(*) AS n FROM contract_register')).rows[0].n);
    await expect(createContract({ kind: 'partner', inn: liquidatedInn, docDate: '2094-12-02', confirmInactive: true, confirmUnverified: true }, owner))
      .rejects.toMatchObject({ status: 422, code: 'party_liquidated', message: expect.stringContaining('ликвидирована') });
    expect(await partiesWithInn(liquidatedInn)).toEqual([]);
    expect(Number((await pool.query('SELECT count(*) AS n FROM contract_register')).rows[0].n)).toBe(before);
  });

  it('организация в ликвидации: без подтверждения — отказ с предупреждением, с подтверждением — договор и предупреждение в ответе', SLOW, async () => {
    mockDadata({ [liquidatingInn]: partyResponse(liquidatingInn, `${MARK} ЛИКВИДИРУЕТСЯ`, 'LIQUIDATING') });
    await expect(createContract({ kind: 'partner', inn: liquidatingInn, docDate: '2094-12-03' }, owner))
      .rejects.toMatchObject({ status: 409, code: 'party_inactive', message: expect.stringContaining('ликвидации') });
    expect(await partiesWithInn(liquidatingInn)).toEqual([]);

    const made = await createContract({ kind: 'partner', inn: liquidatingInn, docDate: '2094-12-03', confirmInactive: true }, owner);
    expect(made.party).toMatchObject({ state: 'LIQUIDATING', stateLabel: 'Ликвидируется', active: false });
    expect(made.warnings.join(' ')).toContain('в процессе ликвидации');
    expect(made.contract.number).toBe('03/12-94/РФ');
    const status = (await pool.query(`SELECT data->>'party_status' AS s FROM records WHERE id = $1`, [made.counterparty.id])).rows[0].s;
    expect(status).toBe('Ликвидируется');
  });

  it('DaData недоступна: без подтверждения — отказ; с подтверждением — только по существующей карточке', SLOW, async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 500 })));
    await expect(createContract({ kind: 'partner', inn: activeInn, docDate: '2095-01-10' }, owner))
      .rejects.toMatchObject({ status: 409, code: 'party_unverified' });
    await expect(createContract({ kind: 'partner', inn: innOf(4), docDate: '2095-01-10', confirmUnverified: true }, owner))
      .rejects.toMatchObject({ status: 422, code: 'party_card_required' });

    const made = await createContract({ kind: 'partner', inn: activeInn, docDate: '2095-01-10', confirmUnverified: true }, owner);
    expect(made.party).toMatchObject({ verified: false, state: null, active: false });
    expect(made.warnings.join(' ')).toContain('не проверена по ЕГРЮЛ');
    expect(made.contract.number).toBe('01/01-95/РФ');
  });

  it('ИНН, которого нет в ЕГРЮЛ, и неизвестный БИК — отказ до первой записи', SLOW, async () => {
    const unknown = innOf(5);
    mockDadata({ [activeInn]: partyResponse(activeInn, `${MARK} РОМАШКА`, 'ACTIVE') });
    await expect(createContract({ kind: 'partner', inn: unknown, docDate: '2095-02-01' }, owner))
      .rejects.toMatchObject({ status: 422, code: 'party_not_found' });
    const contracts = async () => Number((await pool.query(`SELECT count(*) AS n FROM records WHERE counterparty_id = $1`, [created.counterparty.id])).rows[0].n);
    const before = await contracts();
    await expect(createContract({ kind: 'partner', inn: activeInn, docDate: '2095-02-01', bankBik: '044525000' }, owner))
      .rejects.toMatchObject({ status: 422, code: 'bank_not_found' });
    expect(await contracts()).toBe(before);
  });

  it('неверный ИНН и неизвестный вид отклоняются схемой; клиенту с личным кабинетом создание и реестр закрыты', SLOW, async () => {
    await expect(createContract({ kind: 'partner', inn: '1234567890' }, owner)).rejects.toThrow(/контрольной суммы/);
    await expect(createContract({ kind: 'поставка', inn: activeInn }, owner)).rejects.toThrow();
    await expect(createContract({ kind: 'partner' }, owner)).rejects.toThrow(/ИНН контрагента или карточку/);
    await expect(createContract({ kind: 'partner', inn: activeInn }, client)).rejects.toMatchObject({ status: 403 });
    await expect(listContracts({ limit: 10, offset: 0 }, client)).rejects.toMatchObject({ status: 403 });
    expect((await contractFormInfo(client)).canCreate).toBe(false);
  });

  const persons = [{ name: 'Смирнов Дмитрий Алексеевич', email: 'dsmirnov@partner.example.com' }];

  it('NDA: формат NN-MM/YYYY, лица с доступом, срок действия и ссылка на партнёрское соглашение из реестра; заглушки больше нет', SLOW, async () => {
    mockDadata({ [activeInn]: partyResponse(activeInn, `${MARK} РОМАШКА`, 'ACTIVE') });
    // Партнёрский договор контрагента уже в реестре (его создали выше), п. 6 NDA ссылается на последний из них.
    const partner = (await listContracts({ kind: 'partner', q: activeInn, limit: 5, offset: 0 }, owner)).rows[0]!;
    const nda = await createContract({ kind: 'nda', counterpartyId: created.counterparty.id, docDate: '2094-11-28', validUntil: '2097-11-28',
      accessPersons: [...persons, { name: 'Иванова Анна', email: 'ivanova@partner.example.com' }] }, owner);
    expect(nda.contract.number).toBe('01-11/2094');
    expect(nda.warnings).not.toContain(CONTRACT_STUB_WARNING);
    expect(nda.warnings.some((w) => w.includes('последнее из реестра'))).toBe(true);
    const text = await textOf(nda.document!.attachmentId);
    expect(text).not.toContain('ЗАГЛУШКА');
    expect(text).toContain('№ 01-11/2094');
    expect(text).toContain('представители Стороны 2: Смирнов Дмитрий Алексеевич dsmirnov@partner.example.com, Иванова Анна ivanova@partner.example.com.');
    expect(text).toContain(`Партнёрского соглашения № ${partner.number}`);
    expect(text).toContain(`ИНН ${activeInn}`);
    expect(text).not.toMatch(/[{}]/);
    const card = (await pool.query(`SELECT data FROM records WHERE id = $1`, [nda.contract.id])).rows[0].data;
    expect(card).toMatchObject({ access_persons: 'Смирнов Дмитрий Алексеевич dsmirnov@partner.example.com\nИванова Анна ivanova@partner.example.com', related_number: partner.number });
  });

  it('NDA: без лиц с доступом договор не создаётся; явная ссылка на соглашение главнее реестра; пара «номер + дата» неделима', SLOW, async () => {
    mockDadata({ [activeInn]: partyResponse(activeInn, `${MARK} РОМАШКА`, 'ACTIVE') });
    await expect(createContract({ kind: 'nda', counterpartyId: created.counterparty.id, docDate: '2094-11-29' }, owner)).rejects.toThrow(/лиц/i);
    await expect(createContract({ kind: 'nda', counterpartyId: created.counterparty.id, docDate: '2094-11-29', accessPersons: persons, relatedNumber: '77' }, owner))
      .rejects.toThrow(/вместе|дат/i);
    await expect(createContract({ kind: 'partner', counterpartyId: created.counterparty.id, docDate: '2094-11-29', accessPersons: persons }, owner)).rejects.toThrow();
    const nda = await createContract({ kind: 'nda', counterpartyId: created.counterparty.id, docDate: '2094-11-29', accessPersons: persons,
      relatedNumber: '01', relatedDate: '2026-06-19' }, owner);
    expect(nda.contract.number).toBe('02-11/2094');
    expect(nda.warnings.some((w) => w.includes('последнее из реестра'))).toBe(false);
    expect(await textOf(nda.document!.attachmentId)).toContain('Партнёрского соглашения № 01 от «19» июня 2026 г.');
  });

  it('NDA без партнёрского соглашения ни в реестре, ни в запросе — отказ до записи', SLOW, async () => {
    const lonely = innOf(8);
    mockDadata({ [lonely]: partyResponse(lonely, `${MARK} ОДИНОКАЯ`, 'ACTIVE') });
    await expect(createContract({ kind: 'nda', inn: lonely, docDate: '2094-12-01', accessPersons: persons }, owner))
      .rejects.toMatchObject({ status: 422, code: 'related_agreement_required' });
    const left = await pool.query(`SELECT count(*)::int AS n FROM contract_register WHERE party_inn = $1`, [lonely]);
    expect(left.rows[0].n).toBe(0);
  });

  it('исторический NDA без карточки учитывается: после № 01-06 следующий NDA того же года — 02; партнёрский счёт не задет', SLOW, async () => {
    const acc = await accountId();
    const ndaCard = async () => { const id = (await createRecord({ objectTypeKey: 'contract', title: `${MARK} пустой NDA`, data: {}, assigneeIds: [owner.userId] }, owner.userId)).id; records.push(id); return id; };
    await pool.query(`INSERT INTO contract_register (account_id, kind, year, seq, number, doc_date, party_title, party_inn, historical)
      VALUES ($1, 'nda', 2097, 1, '01-06/2097', '2097-06-19', 'ООО «Партнёр-1»', '7700000023', true)`, [acc]);
    expect(await previewContractNumber('nda', '2097-11-28')).toBe('02-11/2097');
    const issued = await registerContract({ kind: 'nda', recordId: await ndaCard(), docDate: '2097-11-28', partyTitle: null, partyInn: null, userId: owner.userId });
    expect(issued.number).toBe('02-11/2097');
    expect(await previewContractNumber('nda', '2098-01-10')).toBe('01-01/2098');
    expect(await previewContractNumber('partner', '2097-01-10')).toBe('01/01-97/РФ');
  });

  it('миграция 0289 внесла исторический NDA в реестр аккаунта 1, если аккаунт существовал при миграции', SLOW, async () => {
    const row = (await pool.query(`SELECT number, doc_date::text AS d, party_inn, historical FROM contract_register
      WHERE kind = 'nda' AND year = 2026 AND seq = 1 AND account_id = 1`)).rows[0];
    // На чистой базе CI аккаунт появляется позже миграций, и строки нет — как у партнёрских № 01 и № 02 из 0287.
    if (row) {
      expect(row).toMatchObject({ number: '01-06/2026', d: '2026-06-19', historical: true });
      expect(row.party_inn).toMatch(/^\d{10}$/);
    }
  });

  it('карточку удалили — номер остаётся в реестре занятым: строку видит администратор, участнику она не показывается', SLOW, async () => {
    mockDadata({ [activeInn]: partyResponse(activeInn, `${MARK} РОМАШКА`, 'ACTIVE') });
    const gone = await createContract({ kind: 'partner', inn: activeInn, docDate: '2095-03-01' }, owner);
    await pool.query('UPDATE records SET deleted_at = now() WHERE id = $1', [gone.contract.id]);

    const seen = await listContracts({ q: gone.contract.number!, limit: 10, offset: 0 }, owner);
    expect(seen.rows).toHaveLength(1);
    expect(seen.statuses).toContainEqual({ key: 'no_card', name: 'Карточка удалена' });
    expect((await listContracts({ q: gone.contract.number!, status: 'no_card', limit: 10, offset: 0 }, owner)).total).toBe(1);
    expect(seen.rows[0]).toMatchObject({ number: gone.contract.number, recordId: null, title: null, statusKey: 'no_card',
      statusName: 'Карточка удалена', historical: false, attachmentId: null, party: { id: null, inn: activeInn } });
    // Редакция шаблона — свойство строки реестра: карточку удалили, а по какому тексту договор печатали, видно.
    expect(seen.rows[0]!.template).toEqual(gone.document!.template);
    const member: Viewer = { userId: owner.userId, role: 'member', isStaff: true };
    expect((await listContracts({ q: gone.contract.number!, limit: 10, offset: 0 }, member)).total).toBe(0);
    // Следующий договор номер удалённого не повторяет.
    const next = await createContract({ kind: 'partner', inn: activeInn, docDate: '2095-03-02' }, owner);
    expect(next.contract.number).not.toBe(gone.contract.number);
    expect(Number(next.contract.number!.slice(0, 2))).toBe(Number(gone.contract.number!.slice(0, 2)) + 1);
  });

  it('форма знает следующий номер каждого вида', SLOW, async () => {
    const info = await contractFormInfo(owner);
    expect(info.canCreate).toBe(true);
    expect(info.dadata).toBe(true);
    expect(info.kinds.map((k) => k.key)).toEqual(['partner', 'nda']);
    expect(info.kinds.find((k) => k.key === 'partner')?.nextNumber).toMatch(/^\d{2,}\/\d{2}-\d{2}\/РФ$/);
    expect(info.kinds.find((k) => k.key === 'nda')).toMatchObject({ stub: false, nextNumber: expect.stringMatching(/^\d{2,}-\d{2}\/\d{4}$/) });
  });

  it('GET шаблонов не меняет updated_at и не перезаписывает явно сохранённый DEFAULT_NUMBER_RULE (#411)', SLOW, async () => {
    const ensured = await ensureContractTemplate('partner', owner.userId);
    const id = ensured.id;
    const orig = (await pool.query(
      `SELECT settings, updated_at FROM document_templates WHERE id = $1`,
      [id],
    )).rows[0] as { settings: unknown; updated_at: Date };
    try {
      // (a) Повторные чтения listDocxTemplates / getDocxTemplate не меняют updated_at (даже при пустом settings)
      await pool.query('UPDATE document_templates SET settings = $2::jsonb WHERE id = $1', [id, JSON.stringify({})]);
      const tsBeforeReads = (await pool.query('SELECT updated_at FROM document_templates WHERE id = $1', [id])).rows[0].updated_at as Date;
      await listDocxTemplates();
      await listDocxTemplates();
      const read1 = await getDocxTemplate(id);
      const read2 = await getDocxTemplate(id);
      expect(read1?.settings.numberRule).toBe('{seq:2}/{mm}-{yy}/РФ');
      expect(read2?.settings.numberRule).toBe('{seq:2}/{mm}-{yy}/РФ');
      const tsAfterReads = (await pool.query('SELECT updated_at FROM document_templates WHERE id = $1', [id])).rows[0].updated_at as Date;
      expect(tsAfterReads.getTime()).toBe(tsBeforeReads.getTime());

      // (b) Явно сохранённый администратором DEFAULT_NUMBER_RULE сохраняется между последующими GET
      const saved = await updateTemplateSettings(id, { settings: { series: '', numberRule: DEFAULT_NUMBER_RULE } });
      expect(saved.settings).toEqual({ series: '', numberRule: DEFAULT_NUMBER_RULE });
      const tsAfterSave = (await pool.query('SELECT updated_at FROM document_templates WHERE id = $1', [id])).rows[0].updated_at as Date;

      const afterGet = await getDocxTemplate(id);
      const afterList = (await listDocxTemplates()).find((t) => t.id === id);
      expect(afterGet?.settings).toEqual({ series: '', numberRule: DEFAULT_NUMBER_RULE });
      expect(afterList?.settings).toEqual({ series: '', numberRule: DEFAULT_NUMBER_RULE });
      const tsFinal = (await pool.query('SELECT updated_at FROM document_templates WHERE id = $1', [id])).rows[0].updated_at as Date;
      expect(tsFinal.getTime()).toBe(tsAfterSave.getTime());
    } finally {
      await pool.query(
        'UPDATE document_templates SET settings = $2::jsonb, updated_at = $3 WHERE id = $1',
        [id, JSON.stringify(orig!.settings), orig!.updated_at],
      );
    }
  });
});

describe('MCP: contract_create и contract_list', () => {
  const inn = innOf(6);

  it('contract_list входит в набор нового ключа, contract_create выдаётся только явно; оба — в группе «Договоры»', () => {
    expect(READ_ONLY_KEY_TOOLS).toContain('contract_list');
    expect(DEFAULT_KEY_TOOLS).toContain('contract_list');
    expect(DEFAULT_KEY_TOOLS).not.toContain('contract_create');
    expect(keyToolGroup('contract_create')).toBe('contracts');
    expect(keyToolGroup('contract_list')).toBe('contracts');
    expect(findTool('contract_create')?.inputSchema.required).toEqual(['kind']);
  });

  it('агент создаёт договор и находит его в реестре; лишний аргумент отклоняется', SLOW, async () => {
    mockDadata({ [inn]: partyResponse(inn, `${MARK} АГЕНТ`, 'ACTIVE') });
    const create = findTool('contract_create')!;
    const list = findTool('contract_list')!;
    const made = await create.handler({ kind: 'partner', inn, docDate: '2096-05-20' }, owner) as Awaited<ReturnType<typeof createContract>>;
    expect(made.contract.number).toBe('01/05-96/РФ');
    expect(made.document).not.toBeNull();
    expect(made.document!.template).toMatchObject({ edition: 1, version: expect.any(Number) });
    expect(made.document!.template!.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(made.warnings.join(' ')).toContain('банковские реквизиты');

    const page = await list.handler({ kind: 'partner', q: inn }, owner) as Awaited<ReturnType<typeof listContracts>>;
    expect(page.total).toBe(1);
    expect(page.rows[0]).toMatchObject({ number: '01/05-96/РФ', recordId: made.contract.id });
    expect(page.rows[0]!.template).toEqual(made.document!.template);
    expect(page.rows[0]!.templateHistory).toEqual([made.document!.template]);
    expect(((await list.handler(undefined, owner)) as { total: number }).total).toBeGreaterThan(0);

    await expect(create.handler({ kind: 'partner', inn, number: '77/77' }, owner)).rejects.toThrow();
    await expect(list.handler({ kind: 'supply' }, owner)).rejects.toThrow();
    await expect(create.handler({ kind: 'partner', inn }, client)).rejects.toMatchObject({ status: 403 });
    await expect(list.handler({}, client)).rejects.toMatchObject({ status: 403 });
  });

  it('недействующая организация: агент получает отказ с предупреждением, а не договор', SLOW, async () => {
    const bankrupt = innOf(7);
    mockDadata({ [bankrupt]: partyResponse(bankrupt, `${MARK} БАНКРОТ`, 'BANKRUPT') });
    await expect(findTool('contract_create')!.handler({ kind: 'nda', inn: bankrupt, docDate: '2096-05-21', accessPersons: [{ name: 'Иванов Иван', email: 'ivan@example.ru' }] }, owner))
      .rejects.toMatchObject({ status: 409, code: 'party_inactive', message: expect.stringContaining('банкротства') });
  });
});
