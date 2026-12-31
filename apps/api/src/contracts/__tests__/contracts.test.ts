import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CONTRACT_KIND_KEYS, accessPersonsText, CONTRACT_KINDS, CONTRACT_VENDOR_DEFAULTS,
  resolveContractVendorDefaults, TEMPLATE_FIELDS, partyStatePolicy, type PartyStateCode,
} from '@avateam/shared';
import { findBankByBic } from '../../integrations/dadata.js';
import { analyzeTemplate, fillTemplate } from '../../document-workflows/templates/docx/fill.js';
import { docxContent } from '../../document-workflows/templates/docx/text.js';
import { shortPersonName, templateFieldValues } from '../../document-workflows/templates/field-values.js';
import {
  checkNumberRule, counterYear, formatContractNumber, parseContractNumber,
} from '../../document-workflows/templates/numbering.js';
import { readContractTemplate } from '../builtin-templates.js';
import { contractPartyOf, legalName, lookupBank, lookupParties, quoted } from '../party.js';
import { personGenitive, postGenitive, signerSuggestion } from '../ru-genitive.js';

/**
 * Типовые договоры без базы: формат номера, правило о недействующей
 * организации, разбор ответов DaData и сами файлы шаблонов из репозитория —
 * каждый тег в них известен каталогу, и заполненный договор не содержит ни
 * одной незакрытой скобки. Запись в реестр и гонки — в test/contracts.test.ts.
 */

function mockFetch(payload: unknown, status = 200): ReturnType<typeof vi.fn> {
  const mock = vi.fn(async () => new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } }));
  vi.stubGlobal('fetch', mock);
  return mock;
}

let savedKey: string | undefined;
beforeEach(() => { savedKey = process.env.DADATA_API_KEY; process.env.DADATA_API_KEY = 'test-token'; });
afterEach(() => {
  if (savedKey === undefined) delete process.env.DADATA_API_KEY; else process.env.DADATA_API_KEY = savedKey;
  vi.unstubAllGlobals();
});

describe('формат номера договора', () => {
  const PARTNER = CONTRACT_KINDS.partner.numberRule;

  it('партнёрский — NN/MM-YY/РФ', () => {
    expect(formatContractNumber(PARTNER, { series: '', seq: 2, year: 2026, month: 7 })).toBe('02/07-26/РФ');
    expect(formatContractNumber(PARTNER, { series: '', seq: 3, year: 2026, month: 11 })).toBe('03/11-26/РФ');
  });

  it('сотый договор не обрезается до двух цифр', () => {
    expect(formatContractNumber(PARTNER, { series: '', seq: 100, year: 2026, month: 12 })).toBe('100/12-26/РФ');
  });

  it('у NDA формат NN-MM/YYYY, и чужой номер по его правилу не разбирается', () => {
    const NDA = CONTRACT_KINDS.nda.numberRule;
    expect(formatContractNumber(NDA, { series: '', seq: 1, year: 2026, month: 6 })).toBe('01-06/2026');
    expect(formatContractNumber(NDA, { series: '', seq: 2, year: 2026, month: 11 })).toBe('02-11/2026');
    expect(parseContractNumber(NDA, '', '01-06/2026')).toEqual({ seq: 1, year: 2026 });
    expect(parseContractNumber(NDA, '', '03/11-26/РФ')).toBeNull();
    expect(parseContractNumber(PARTNER, '', '01-06/2026')).toBeNull();
    expect(parseContractNumber(PARTNER, '', '02/07-26/рф')).toEqual({ seq: 2, year: 2026 });
  });

  it('правила обоих видов проходят проверку, счётчик — по году, а не по месяцу', () => {
    for (const key of CONTRACT_KIND_KEYS) {
      expect(checkNumberRule(CONTRACT_KINDS[key].numberRule)).toEqual({ ok: true });
      expect(counterYear(CONTRACT_KINDS[key].numberRule, 2026)).toBe(2026);
    }
  });

  it('номер с месяцем без даты не собирается — молча «00» не ставим', () => {
    expect(() => formatContractNumber(PARTNER, { series: '', seq: 1, year: 2026 })).toThrow(/дата договора/);
    expect(() => formatContractNumber(PARTNER, { series: '', seq: 1, year: 2026, month: 13 })).toThrow(/дата договора/);
  });

  it('resolveContractVendorDefaults переопределяет реквизиты вендора из JSON', () => {
    const custom = resolveContractVendorDefaults(JSON.stringify({
      title: 'ООО «Вектор»',
      city: 'Казань',
      data: { inn: '7700000016', ceo: 'Петров Пётр Петрович' },
    }));
    expect(custom.title).toBe('ООО «Вектор»');
    expect(custom.city).toBe('Казань');
    expect(custom.data.inn).toBe('7700000016');
    expect(custom.data.ceo).toBe('Петров Пётр Петрович');
    expect(custom.data.ceo_post).toBe('Генеральный директор');
  });
});

describe('статус организации в ЕГРЮЛ', () => {
  it('действующая — без предупреждений', () => {
    expect(partyStatePolicy('ACTIVE')).toEqual({ level: 'ok', message: null });
  });

  it('ликвидированная — блок; ликвидация, банкротство, реорганизация и неизвестный статус — только с подтверждением', () => {
    expect(partyStatePolicy('LIQUIDATED')).toMatchObject({ level: 'block', message: expect.stringContaining('ликвидирована') });
    for (const state of ['LIQUIDATING', 'BANKRUPT', 'REORGANIZING'] as PartyStateCode[]) {
      expect(partyStatePolicy(state)).toMatchObject({ level: 'confirm', message: expect.stringContaining('подтверждением') });
    }
    expect(partyStatePolicy(null)).toMatchObject({ level: 'confirm', message: expect.stringContaining('не определён') });
  });
});

const raw = (status: string, extra: Record<string, unknown> = {}) => ({
  value: 'ООО "ПРИМЕР ТЕХ"',
  data: {
    inn: '7700000016', kpp: '770001001', ogrn: '1027700000017', type: 'LEGAL', branch_type: 'MAIN',
    name: { short_with_opf: 'ООО "ПРИМЕР ТЕХ"', full_with_opf: 'ОБЩЕСТВО С ОГРАНИЧЕННОЙ ОТВЕТСТВЕННОСТЬЮ "ПРИМЕР ТЕХ"' },
    address: { value: 'г Москва, ул Примерная, д 10', unrestricted_value: '123456, г Москва, ул Примерная, д 10' },
    management: { name: 'Петров Александр Александрович', post: 'ГЕНЕРАЛЬНЫЙ ДИРЕКТОР' },
    state: { status }, ...extra,
  },
});

describe('организация по ИНН из DaData', () => {
  it('действующая: наименования, реквизиты, руководитель с должностью и подсказка «в лице»', () => {
    expect(contractPartyOf(raw('ACTIVE'))).toEqual({
      shortName: 'ООО «ПРИМЕР ТЕХ»', fullName: 'Общество с ограниченной ответственностью «ПРИМЕР ТЕХ»',
      inn: '7700000016', kpp: '770001001', ogrn: '1027700000017', address: '123456, г Москва, ул Примерная, д 10',
      ceoName: 'Петров Александр Александрович', ceoPost: 'Генеральный директор',
      signerSuggestion: 'Генерального директора Петрова Александра Александровича, действующего на основании Устава',
      kind: 'legal', branch: 'main', state: 'ACTIVE', stateLabel: 'Действующая', active: true, policy: { level: 'ok', message: null },
    });
  });

  it('ликвидированная: недействующая, договор заблокирован', () => {
    const party = contractPartyOf(raw('LIQUIDATED'));
    expect(party).toMatchObject({ state: 'LIQUIDATED', stateLabel: 'Ликвидирована', active: false });
    expect(party.policy.level).toBe('block');
  });

  it('незнакомый статус не считается действующим', () => {
    expect(contractPartyOf(raw('НЕПОНЯТНО'))).toMatchObject({ state: null, stateLabel: 'Статус не указан', active: false, policy: { level: 'confirm' } });
  });

  it('ИП: руководителя и подсказки подписанта нет', () => {
    const party = contractPartyOf({ value: 'ИП Петров Пётр Петрович', data: { inn: '770123456789', type: 'INDIVIDUAL', state: { status: 'ACTIVE' } } });
    expect(party).toMatchObject({ kind: 'individual', ceoName: null, ceoPost: null, signerSuggestion: null, kpp: '' });
  });

  it('запрос идёт в findById/party по ИНН; чужой ИНН из ответа отбрасывается', async () => {
    const fetchMock = mockFetch({ suggestions: [raw('ACTIVE'), { value: 'ООО "ДРУГАЯ"', data: { inn: '7700000023' } }] });
    const found = await lookupParties('7700000016');
    expect(found.map((f) => f.party.inn)).toEqual(['7700000016']);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/findById\/party$/);
    expect(JSON.parse(String(init.body))).toMatchObject({ query: '7700000016', branch_type: 'MAIN' });
    expect((init.headers as Record<string, string>).Authorization).toBe('Token test-token');
  });

  it('запрос с КПП филиала ищет именно филиал (без branch_type MAIN) и отбрасывает чужой КПП (#551)', async () => {
    const branch = raw('ACTIVE', { kpp: '540602001', branch_type: 'BRANCH', address: { value: 'г Новосибирск', unrestricted_value: '630000, г Новосибирск' } });
    const fetchMock = mockFetch({ suggestions: [raw('ACTIVE'), branch] });
    const found = await lookupParties('7700000016', ' 540602001 ');
    expect(found).toHaveLength(1);
    expect(found[0]!.party).toMatchObject({ kpp: '540602001', branch: 'branch', address: '630000, г Новосибирск' });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({ query: '7700000016', kpp: '540602001' });
    expect(body).not.toHaveProperty('branch_type');
  });

  it('кавычки и регистр формы собственности приводятся к виду договора, название в кавычках не трогается', () => {
    expect(quoted('ООО "ТД "РОМАШКА"')).toBe('ООО «ТД «РОМАШКА»');
    expect(legalName('АКЦИОНЕРНОЕ ОБЩЕСТВО "РЖД"')).toBe('Акционерное общество «РЖД»');
    expect(legalName('ИП Петров Пётр Петрович')).toBe('ИП Петров Пётр Петрович');
  });
});

describe('банк по БИК из DaData', () => {
  const BANK = { suggestions: [{ value: 'АО «ПРИМЕР-БАНК»', data: {
    bic: '044525593', correspondent_account: '30101810200000000593', payment_city: 'г. Москва',
    name: { payment: 'АО "ПРИМЕР-БАНК"', short: 'ПРИМЕР-БАНК' }, address: { value: 'г Москва, ул Тестовая, д 27' }, state: { status: 'ACTIVE' },
  } }] };

  it('название, корр. счёт и город — из findById/bank', async () => {
    const fetchMock = mockFetch(BANK);
    expect(await findBankByBic('044525593')).toEqual({
      name: 'АО "ПРИМЕР-БАНК"', bic: '044525593', correspondentAccount: '30101810200000000593', city: 'г. Москва',
      address: 'г Москва, ул Тестовая, д 27', status: 'ACTIVE',
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/findById\/bank$/);
    expect(JSON.parse(String(init.body))).toMatchObject({ query: '044525593' });
  });

  it('БИК, которого нет в справочнике, и ответ с другим БИК — «не найден», а не чужой банк', async () => {
    mockFetch({ suggestions: [] });
    expect(await findBankByBic('044525000')).toBeNull();
    mockFetch(BANK);
    expect(await lookupBank('044525225')).toBeNull();
  });

  it('банк с отозванной лицензией помечен недействующим; без статуса — действующим не объявляем недействующим', async () => {
    mockFetch({ suggestions: [{ value: 'БАНК', data: { bic: '044525593', name: { payment: 'БАНК' }, state: { status: 'LIQUIDATED' } } }] });
    expect(await lookupBank('044525593')).toMatchObject({ active: false, correspondentAccount: null, city: null });
    mockFetch({ suggestions: [{ value: 'БАНК', data: { bic: '044525593', name: { payment: 'БАНК' } } }] });
    expect(await lookupBank('044525593')).toMatchObject({ active: true });
  });

  it('без ключа DaData запрос не уходит — понятный отказ', async () => {
    delete process.env.DADATA_API_KEY;
    const fetchMock = mockFetch(BANK);
    await expect(findBankByBic('044525593')).rejects.toMatchObject({ status: 503 });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('подсказка «в лице кого»', () => {
  it('типовые ФИО руководителей склоняются верно', () => {
    expect(personGenitive('Иванова Елена Владимировна')).toBe('Ивановой Елены Владимировны');
    expect(personGenitive('Смирнов Дмитрий Алексеевич')).toBe('Смирнова Дмитрия Алексеевича');
    expect(personGenitive('Воронец Андрей Валерьевич')).toBe('Воронца Андрея Валерьевича');
    expect(personGenitive('Петров Александр Александрович')).toBe('Петрова Александра Александровича');
  });

  it('частые формы имён и фамилий', () => {
    expect(personGenitive('Петровская Мария Ильинична')).toBe('Петровской Марии Ильиничны');
    expect(personGenitive('Белый Игорь Павлович')).toBe('Белого Игоря Павловича');
    expect(personGenitive('Римский-Корсаков Николай Андреевич')).toBe('Римского-Корсакова Николая Андреевича');
    expect(personGenitive('Кузьмина Ольга Сергеевна')).toBe('Кузьминой Ольги Сергеевны');
  });

  it('несклоняемое и непонятное остаётся как есть — ошибку человек увидит, а неверное склонение нет', () => {
    expect(personGenitive('Шевченко Тарас Григорьевич')).toBe('Шевченко Тараса Григорьевича');
    expect(personGenitive('Черных Анна Петровна')).toBe('Черных Анны Петровны');
    expect(personGenitive('Ким Чен')).toBe('Ким Чен');
    expect(personGenitive('Алиев Ильхам Гейдар оглы')).toBe('Алиев Ильхам Гейдар оглы');
  });

  it('должность — до существительного, хвост не трогаем', () => {
    expect(postGenitive('ГЕНЕРАЛЬНЫЙ ДИРЕКТОР')).toBe('Генерального директора');
    expect(postGenitive('Директор по развитию')).toBe('Директора по развитию');
    expect(postGenitive('ИСПОЛНИТЕЛЬНЫЙ ДИРЕКТОР')).toBe('Исполнительного директора');
    expect(postGenitive('Управляющий')).toBe('Управляющего');
  });

  it('без ФИО подсказки нет; женское отчество даёт «действующей» (W9-08)', () => {
    expect(signerSuggestion('Директор', null)).toBeNull();
    expect(signerSuggestion(null, 'Смирнов Дмитрий Алексеевич')).toBe('Смирнова Дмитрия Алексеевича, действующего на основании Устава');
    expect(signerSuggestion('ГЕНЕРАЛЬНЫЙ ДИРЕКТОР', 'Иванова Елена Владимировна'))
      .toBe('Генерального директора Ивановой Елены Владимировны, действующей на основании Устава');
    expect(CONTRACT_VENDOR_DEFAULTS.data.signer).toContain('на основании Устава');
  });

  it('подпись под договором — фамилия с инициалами', () => {
    expect(shortPersonName('Иванова Елена Владимировна')).toBe('Иванова Е.В.');
    expect(shortPersonName('Алиев Ильхам Гейдар оглы')).toBe('Алиев И.Г.');
    expect(shortPersonName('Ромашка')).toBe('Ромашка');
    expect(shortPersonName(null)).toBeNull();
  });
});

describe('файлы шаблонов из репозитория', () => {
  const party = {
    title: 'ООО «Пример Тех»',
    data: {
      legal_name: 'Общество с ограниченной ответственностью «Пример Тех»', inn: '7700000016', kpp: '770001001', ogrn: '1027700000017',
      legal_address: '123456, г. Москва, ул. Примерная, д. 10', ceo: 'Петров Александр Александрович', ceo_post: 'Генеральный директор',
      signer: 'Генерального директора Петрова Александра Александровича, действующего на основании Устава',
      bank_name: 'АО «ПРИМЕР-БАНК»', bank_bik: '044525593', bank_account: '40702810000000000001', bank_corr: '30101810200000000593',
    },
  };
  const values = (withBank: boolean) => templateFieldValues({
    doc: { number: '03/11-26/РФ', edition: 1, date: '2026-11-28', city: CONTRACT_VENDOR_DEFAULTS.city },
    contract: { title: 'Партнёрский договор — ООО «Пример Тех»', kind: 'Партнёрский договор', subject: null, paymentTerms: null,
      amount: null, monthly: null, currency: 'RUB', startDate: null, endDate: '2027-11-28', dueDate: null },
    party: withBank ? party : { ...party, data: { ...party.data, bank_name: '', bank_bik: '', bank_account: '', bank_corr: '' } },
    contact: null, manager: null,
    our: { title: CONTRACT_VENDOR_DEFAULTS.title, data: CONTRACT_VENDOR_DEFAULTS.data },
  });

  it('каждый тег обоих шаблонов известен каталогу полей; номер, дата и обе стороны обязательны', async () => {
    const known = new Set(TEMPLATE_FIELDS.map((f) => f.key));
    for (const key of CONTRACT_KIND_KEYS) {
      const { fields } = analyzeTemplate(await readContractTemplate(key));
      expect(fields.every((f) => known.has(f.key))).toBe(true);
      const required = fields.filter((f) => !f.optional).map((f) => f.key);
      for (const must of ['doc.number', 'doc.date_quoted', 'doc.city', 'party.name', 'party.legal_name', 'party.inn', 'party.signer',
        'our.name', 'our.inn', 'our.signer']) expect(required).toContain(must);
      // Банк контрагента необязателен: счёт из ЕГРЮЛ не приходит, и черновик формируют без него.
      expect(fields.find((f) => f.key === 'party.bank_account')).toEqual({ key: 'party.bank_account', optional: true });
    }
  });

  it('партнёрский: поля подставлены, условия договора на месте, незаполненных скобок нет', async () => {
    const text = docxContent(fillTemplate(await readContractTemplate('partner'), values(true))).blocks.map((b) => b.text).join('\n');
    expect(text).toContain('Партнёрский договор');
    expect(text).toContain('о продвижении и продажах продуктов № 03/11-26/РФ');
    expect(text).toContain('«28» ноября 2026 г.');
    expect(text).toContain('Общество с ограниченной ответственностью «Пример Тех» (ООО «Пример Тех»), именуемое в дальнейшем «Партнёр», '
      + 'в лице Генерального директора Петрова Александра Александровича, действующего на основании Устава, с другой стороны');
    expect(text).toContain(`ИНН ${CONTRACT_VENDOR_DEFAULTS.data.inn} КПП ${CONTRACT_VENDOR_DEFAULTS.data.kpp}`);
    expect(text).toContain(`Р/с ${CONTRACT_VENDOR_DEFAULTS.data.bank_account}`);
    expect(text).toContain(`в ${CONTRACT_VENDOR_DEFAULTS.data.bank_name}`);
    expect(text).toContain('ИНН 7700000016 КПП 770001001');
    expect(text).toContain('Р/с 40702810000000000001');
    expect(text).toContain('/Петров А.А./');
    expect(text).toContain('Партнёрская программа – программа сотрудничества');
    expect(text).not.toMatch(/[{}]/);
  });

  it('без банка и КПП (ИП) договор формируется без висячих «КПП », «Р/с », «К/с », «БИК » (W9-03)', async () => {
    const ipValues = templateFieldValues({
      doc: { number: '03/11-26/РФ', edition: 1, date: '2026-11-28', city: CONTRACT_VENDOR_DEFAULTS.city },
      contract: { title: 'Партнёрский договор — ИП Петров', kind: 'Партнёрский договор', subject: null, paymentTerms: null,
        amount: null, monthly: null, currency: 'RUB', startDate: null, endDate: '2027-11-28', dueDate: null },
      party: { ...party, data: { ...party.data, inn: '770123456789', kpp: '', bank_name: '', bank_bik: '', bank_account: '', bank_corr: '' } },
      contact: null, manager: null,
      our: { title: CONTRACT_VENDOR_DEFAULTS.title, data: CONTRACT_VENDOR_DEFAULTS.data },
    });
    const text = docxContent(fillTemplate(await readContractTemplate('partner'), ipValues)).blocks.map((b) => b.text).join('\n');
    expect(text).toContain('ИНН 770123456789');
    expect(text).not.toMatch(/ИНН 770123456789\s+КПП/);
    expect(text).not.toMatch(/^(?:Р\/с|К\/с|БИК):?\s*$/m);
    expect(text).not.toContain('40702810000000000001');
    expect(text).not.toMatch(/[{}]/);
  });

  const partnerParty = {
    title: 'ООО «Альфа-Партнёр»',
    data: {
      legal_name: 'Общество с ограниченной ответственностью «АЛЬФА-ПАРТНЁР»', name: 'ООО «Альфа-Партнёр»',
      inn: '7700000023', kpp: '770002001', ogrn: '1027700000028',
      legal_address: '101000, г. Москва, ул. Центральная, д. 8, пом. 1',
      ceo: 'Смирнов Дмитрий Алексеевич', ceo_post: 'Генеральный директор',
      signer: 'Генерального директора Смирнова Дмитрия Алексеевича, действующего на основании Устава',
      bank_name: 'ПАО Банк', bank_bik: '044525225', bank_account: '40702810000000000002', bank_corr: '30101810400000000225',
    },
  };
  const ndaValues = (over: { persons?: string; party?: typeof partnerParty } = {}) => templateFieldValues({
    doc: { number: '01-06/2026', edition: 1, date: '2026-06-19', city: 'Москва' },
    contract: { title: 'NDA — Альфа-Партнёр', kind: 'NDA', subject: null, paymentTerms: null, amount: null, monthly: null, currency: 'RUB',
      startDate: null, endDate: null, dueDate: null, accessPersons: over.persons ?? 'Смирнов Дмитрий Алексеевич dsmirnov@partner.example.com',
      relatedNumber: '01', relatedDate: '2026-06-19' },
    party: over.party ?? partnerParty, contact: null, manager: null,
    our: { title: CONTRACT_VENDOR_DEFAULTS.title, data: CONTRACT_VENDOR_DEFAULTS.data },
  });
  const ndaText = async (v = ndaValues()) => docxContent(fillTemplate(await readContractTemplate('nda'), v)).blocks.map((b) => b.text).join('\n');

  it('NDA — больше не заглушка: вид без пометки, шаблон без заглушечных строк', async () => {
    expect(CONTRACT_KINDS.nda.stub).toBe(false);
    expect(CONTRACT_KINDS.partner.stub).toBe(false);
    const text = await ndaText();
    expect(text).not.toMatch(/ЗАГЛУШКА/);
    expect(text).not.toMatch(/[{}]/);
  });

  it('NDA воспроизводит структуру соглашения: шапка, пункты, список лиц, ссылка на партнёрское соглашение, реквизиты', async () => {
    const text = await ndaText();
    expect(text).toContain('Соглашение\nо неразглашении конфиденциальной информации № 01-06/2026');
    expect(text).toContain('г. Москва');
    expect(text).toContain('«19» июня 2026 г.');
    expect(text).toContain('Общество с ограниченной ответственностью «АЛЬФА-ПАРТНЁР»');
    expect(text).toContain('в лице Генерального директора Смирнова Дмитрия Алексеевича, действующего на основании Устава');
    expect(text).toContain('Доступ к получаемой от Стороны 1 Конфиденциальной информации имеют следующие лица, представители Стороны 2: '
      + 'Смирнов Дмитрий Алексеевич dsmirnov@partner.example.com.');
    expect(text).toContain('Партнёрского соглашения № 01 от «19» июня 2026 г.');
    expect(text).not.toContain('г..');
    expect(text).toContain('ИНН 7700000023');
    expect(text).toContain('/Смирнов Д.А./');
    expect(text).toContain('/Иванов И.И./');
    for (const clause of ['2.1', '2.2', '2.3', '4.1', '4.2', '4.3', '4.4', '4.5', '4.6']) expect(text).toContain(clause);
  });

  it('NDA: несколько лиц с доступом идут в п. 3 через запятую, незаполненных скобок нет', async () => {
    const text = await ndaText(ndaValues({ persons: 'Смирнов Дмитрий Алексеевич dsmirnov@partner.example.com\nИванова Анна ivanova@partner.example.com' }));
    expect(text).toContain('представители Стороны 2: Смирнов Дмитрий Алексеевич dsmirnov@partner.example.com, Иванова Анна ivanova@partner.example.com.');
    expect(text).not.toMatch(/[{}]/);
  });

  it('NDA без банка и КПП контрагента формируется без висячих подписей реквизитов (W9-03)', async () => {
    const noBank = { ...partnerParty, data: { ...partnerParty.data, kpp: '', bank_name: '', bank_bik: '', bank_account: '', bank_corr: '' } };
    const text = await ndaText(ndaValues({ party: noBank }));
    expect(text).toContain('ИНН 7700000023');
    expect(text).not.toMatch(/ИНН 7700000023\s+КПП/);
    expect(text).not.toMatch(/^(?:Р\/с|К\/с|БИК):?\s*$/m);
    expect(text).not.toContain('40702810000000000002');
    expect(text).not.toMatch(/[{}]/);
  });

  it('accessPersonsText собирает «ФИО email» по строке на человека', () => {
    expect(accessPersonsText([{ name: ' Смирнов Дмитрий ', email: 'a@example.com' }, { name: 'Иванова Анна', email: 'c@example.com' }]))
      .toBe('Смирнов Дмитрий a@example.com\nИванова Анна c@example.com');
  });
});
