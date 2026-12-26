import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { createRecord, updateRecord, type Viewer } from '../src/records.js';
import { exists, putFile } from '../src/files/storage.js';
import { dropUnreferenced } from '../src/files/gc.js';
import {
  addTemplateVersion, createDocxTemplate, listDocxTemplates, listTemplateVersions, templateFromAttachment, updateTemplateSettings,
} from '../src/document-workflows/templates/store.js';
import { documentRights, generateEdition, previewEdition } from '../src/document-workflows/templates/editions.js';
import { documentLines } from '../src/document-workflows/templates/lines.js';
import { runComparison } from '../src/document-workflows/templates/comparisons.js';
import { getDocumentDefaults, saveDocumentDefaults, type DocumentDefaults } from '../src/document-workflows/templates/settings.js';
import { TemplateError } from '../src/document-workflows/templates/docx/fill.js';
import { buildDocx } from '../src/document-workflows/templates/__tests__/docx-fixtures.js';
import { generateDocument, listDocuments, listTemplates } from '../src/documents.js';
import { generateWord } from '../src/document-workflows/word.js';
import { assignNumber } from '../src/document-workflows/templates/numbers.js';
import { loadSource } from '../src/document-workflows/templates/source.js';
import { testActorId } from './task-fixture.js';

/**
 * Договоры по шаблонам на живой базе: загрузка .docx-шаблона с версиями,
 * предпросмотр и формирование редакции с номером по правилу, «Сформировать
 * заново», актуальность по полям, сверка экземпляра клиента и права.
 * Логика без базы проверена в src/document-workflows/templates/__tests__;
 * здесь — что SQL, транзакции и права правда так работают.
 */
const SLOW = { timeout: 60000 };
const MARK = `CTPL${Date.now()}`;
const SERIES = `T${Date.now() % 100000}`;
const YY = String(new Date().getUTCFullYear() % 100).padStart(2, '0');

let owner: Viewer;
let member: Viewer;
let party = 0;
let ours = 0;
let contract = 0;
let racer = 0;
let strangerContact = 0;
let deal = 0;
let typed = 0;
let secretTypeId = 0;
let templateId = 0;
let versionId = 0;
let savedDefaults: DocumentDefaults;

const BODY = [
  'ДОГОВОР ОКАЗАНИЯ УСЛУГ № {{doc.number}}',
  'г. {{doc.city}} {{doc.date_quoted}}',
  '1.1. Исполнитель обязуется оказать услуги по сопровождению программ 1С, а Заказчик обязуется принять и оплатить их.',
  '2.1. Стоимость услуг составляет {{contract.amount_full}}, {{contract.vat_text}}.',
  '2.2. Оплата производится в течение 10 рабочих дней с даты выставления счёта.',
  'Заказчик: {{party.name}}, ИНН {{party.inn}}, КПП {{party.kpp?}}',
  'Исполнитель: {{our.name}}, ИНН {{our.inn}}',
];

beforeAll(async () => {
  const actor = await testActorId();
  owner = { userId: actor, role: 'owner', isStaff: true };
  const memberId = Number((await pool.query(`INSERT INTO users (account_id, login, name, surname, role, kind, status, password_hash)
    VALUES ($1, $2, 'Наблюдатель', 'Договоров', 'member', 'staff', 'active', 'x') RETURNING id`, [await accountId(), `${MARK}-m`])).rows[0].id);
  member = { userId: memberId, role: 'member', isStaff: true };
  party = (await createRecord({ objectTypeKey: 'counterparty', title: `${MARK} ООО «Ромашка»`, data: {}, assigneeIds: [] }, actor)).id;
  ours = (await createRecord({ objectTypeKey: 'counterparty', title: `${MARK} ООО «Наша»`, data: {}, assigneeIds: [] }, actor)).id;
  await pool.query('UPDATE records SET data = data || $2::jsonb WHERE id = $1', [party, JSON.stringify({ inn: '7701234567' })]);
  await pool.query('UPDATE records SET data = data || $2::jsonb WHERE id = $1', [ours, JSON.stringify({ inn: '7700000001' })]);
  contract = (await createRecord({ objectTypeKey: 'contract', title: `${MARK} сопровождение`, counterpartyId: party,
    data: {}, assigneeIds: [actor] }, actor)).id;
  await pool.query('UPDATE records SET data = data || $2::jsonb WHERE id = $1', [contract, JSON.stringify({ amount: '120000' })]);
  // Член команды назначен на договор наблюдателем: видит, но не меняет.
  await pool.query(`INSERT INTO record_assignees (record_id, user_id, role) VALUES ($1, $2, 'auditor')`, [contract, memberId]);
  savedDefaults = await getDocumentDefaults();
  await saveDocumentDefaults({ ownPartyId: ours, vatRate: 22, city: 'Москва' });
});

afterAll(async () => {
  try {
    await saveDocumentDefaults(savedDefaults);
    // Документы — раньше записи: вложения под ними защищены от удаления (RESTRICT, 0124).
    await pool.query('DELETE FROM document_comparisons WHERE record_id = $1', [contract]);
    await pool.query('DELETE FROM documents WHERE record_id = $1', [contract]);
    await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [[contract, racer, strangerContact, deal, typed].filter(Boolean)]);
    if (secretTypeId) {
      await pool.query('DELETE FROM records WHERE object_type_id = $1', [secretTypeId]);
      await pool.query('DELETE FROM field_permissions WHERE object_type_id = $1', [secretTypeId]);
      await pool.query('DELETE FROM object_types WHERE id = $1', [secretTypeId]);
    }
    await pool.query('DELETE FROM document_templates WHERE name LIKE $1', [`${MARK}%`]);
    await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [[party, ours]]);
    await pool.query('DELETE FROM document_number_counters WHERE series = $1', [SERIES]);
    await pool.query('DELETE FROM users WHERE login = $1', [`${MARK}-m`]);
  } catch {
    /* уборка не должна валить прогон */
  }
});

describe('шаблон .docx', () => {
  it('загружается с полями и версией 1', SLOW, async () => {
    const template = await createDocxTemplate({ name: `${MARK} Услуги`, objectTypeKey: 'contract',
      settings: { series: SERIES, numberRule: '{серия}-{seq:3}/{yy}' } },
      await buildDocx({ body: BODY }), 'Услуги.docx', owner.userId);
    templateId = template.id;
    versionId = template.current!.id;
    expect(template.isActive).toBe(true);
    expect(template.current?.version).toBe(1);
    expect(template.current?.fields.find((f) => f.key === 'party.kpp')).toEqual({ key: 'party.kpp', optional: true });
  });

  it('неактивный черновик хранится и скачивается, но сервер не формирует по нему документ', SLOW, async () => {
    const defaultsBefore = await getDocumentDefaults();
    const draft = await createDocxTemplate({ name: `${MARK} Черновик`, objectTypeKey: 'contract', isActive: false },
      await buildDocx({ body: BODY }), 'Черновик.docx', owner.userId);
    expect(draft.isActive).toBe(false);
    expect((await pool.query('SELECT is_active FROM document_templates WHERE id = $1', [draft.id])).rows[0].is_active).toBe(false);
    expect((await listDocxTemplates()).find((t) => t.id === draft.id)?.isActive).toBe(false);
    expect(await listTemplateVersions(draft.id)).toHaveLength(1);
    await expect(previewEdition(contract, owner, { templateId: draft.id })).rejects.toMatchObject({ status: 404 });
    await expect(generateEdition(contract, owner, { templateId: draft.id, templateVersionId: draft.current!.id }))
      .rejects.toMatchObject({ status: 404 });
    expect((await pool.query('SELECT 1 FROM documents WHERE template_id = $1', [draft.id])).rowCount).toBe(0);
    expect(await getDocumentDefaults()).toEqual(defaultsBefore);
  });

  it('шаблон с опечаткой в поле не сохраняется и называет ошибку', SLOW, async () => {
    await expect(createDocxTemplate({ name: `${MARK} Плохой` }, await buildDocx({ body: ['{{party.innn}}'] }), 'x.docx', owner.userId))
      .rejects.toThrow(TemplateError);
    const left = await pool.query('SELECT 1 FROM document_templates WHERE name = $1', [`${MARK} Плохой`]);
    expect(left.rowCount).toBe(0);
  });
});

describe('нумерация по умолчанию и настройки шаблона', () => {
  it('шаблон без настроек номер выдаёт сразу — правило по умолчанию без серии', SLOW, async () => {
    const plain = await createDocxTemplate({ name: `${MARK} Без серии`, objectTypeKey: 'contract' },
      await buildDocx({ body: ['Договор № {{doc.number}}'] }), 'Без серии.docx', owner.userId);
    expect(plain.settings).toEqual({ series: '', numberRule: '{seq:3}/{yy}' });
    const preview = await previewEdition(contract, owner, { templateId: plain.id });
    expect(preview.number.value).toMatch(new RegExp(`^\\d{3,}/${YY}$`));
    await updateTemplateSettings(plain.id, { isActive: false });
  });

  it('правило с {серия} без серии не сохраняется; вид и «активен» — сохраняются', SLOW, async () => {
    const plain = await createDocxTemplate({ name: `${MARK} Настройки`, objectTypeKey: 'contract' },
      await buildDocx({ body: ['Договор'] }), 'Настройки.docx', owner.userId);
    await expect(updateTemplateSettings(plain.id, { settings: { numberRule: '{серия}/{seq}' } }))
      .rejects.toMatchObject({ status: 400, message: expect.stringContaining('серия не задана') });
    const saved = await updateTemplateSettings(plain.id, { contractKind: ' Услуги ', isActive: false,
      settings: { series: SERIES, numberRule: '{серия}/{seq}' } });
    expect(saved).toMatchObject({ contractKind: 'Услуги', isActive: false, settings: { series: SERIES, numberRule: '{серия}/{seq}' } });
  });
});

describe('формирование договора', () => {
  it('предпросмотр показывает поля, откуда они и какой номер будет присвоен', SLOW, async () => {
    const preview = await previewEdition(contract, owner, { templateId });
    expect(preview.number).toEqual({ value: `${SERIES}-001/${YY}`, fromCard: false });
    expect(preview.canGenerate).toBe(true);
    const inn = preview.fields.find((f) => f.key === 'party.inn');
    // Источник называет конкретную карточку (GitLab #120, field-sources.ts).
    expect(inn).toMatchObject({ value: '7701234567', state: 'filled', source: `Карточка контрагента (#${party})` });
  });

  it('наблюдатель на записи формировать не может — и интерфейс узнаёт это заранее', SLOW, async () => {
    await expect(previewEdition(contract, member, { templateId })).rejects.toMatchObject({ status: 403 });
    expect(await documentRights(contract, member)).toEqual({ canEdit: false });
    expect(await documentRights(contract, owner)).toEqual({ canEdit: true });
  });

  it('редакция 1: номер записан в карточку, файл и событие в ленте', SLOW, async () => {
    const result = await generateEdition(contract, owner, { templateId, templateVersionId: versionId });
    expect(result.edition).toBe(1);
    const card = (await pool.query(`SELECT data->>'number' AS n FROM records WHERE id = $1`, [contract])).rows[0];
    expect(card.n).toBe(`${SERIES}-001/${YY}`);
    const doc = (await pool.query('SELECT root_id, number, edition FROM documents WHERE id = $1', [result.documentId])).rows[0];
    expect(Number(doc.root_id)).toBe(result.documentId);
    expect(doc.number).toBe(`${SERIES}-001/${YY}`);
    const feed = await pool.query(`SELECT 1 FROM record_actions WHERE record_id = $1 AND payload->>'kind' = 'document_generated'`, [contract]);
    expect(feed.rowCount).toBeGreaterThan(0);
  });

  it('«заново» — редакция 2 со ссылкой на 1; повторно заменить ту же редакцию нельзя', SLOW, async () => {
    const [line] = await documentLines(contract, owner);
    const first = line!.editions[0]!.id;
    const second = await generateEdition(contract, owner, { templateId, templateVersionId: versionId, supersedesId: first });
    expect(second.edition).toBe(2);
    await expect(generateEdition(contract, owner, { templateId, templateVersionId: versionId, supersedesId: first }))
      .rejects.toMatchObject({ status: 409 });
    const number = (await pool.query('SELECT number FROM documents WHERE id = $1', [second.documentId])).rows[0].number;
    expect(number).toBe(`${SERIES}-001/${YY}`);   // «заново» номер не меняет
  });

  it('актуальность: изменившийся ИНН виден, новая версия шаблона — отдельным признаком', SLOW, async () => {
    await updateRecord(party, { data: { inn: '7701234578' } }, owner.userId);
    await addTemplateVersion(templateId, await buildDocx({ body: [...BODY, 'Приложение 1'] }), 'Услуги v2.docx', owner.userId);
    const [line] = await documentLines(contract, owner);
    expect(line!.changedFields?.map((f) => f.key)).toContain('party.inn');
    expect(line!.newTemplateVersion).toBe(true);
  });

  it('устаревшая версия шаблона в запросе — 409, а не договор, которого не видели', SLOW, async () => {
    await expect(generateEdition(contract, owner, { templateId, templateVersionId: versionId })).rejects.toMatchObject({ status: 409 });
  });
});

describe('присвоение номера', () => {
  it('два одновременных присвоения дают карточке один номер, а не два из счётчика', SLOW, async () => {
    racer = (await createRecord({ objectTypeKey: 'contract', title: `${MARK} гонка`, counterpartyId: party,
      data: {}, assigneeIds: [owner.userId] }, owner.userId)).id;
    const settings = { series: SERIES, numberRule: '{серия}-{seq:3}/{yy}' };
    const year = new Date().getUTCFullYear();
    const record = { id: racer, objectTypeKey: 'contract' };
    const [a, b] = await Promise.all([assignNumber(record, settings, year, owner), assignNumber(record, settings, year, owner)]);
    expect(a).toBe(b);
    const card = (await pool.query(`SELECT data->>'number' AS n FROM records WHERE id = $1`, [racer])).rows[0];
    expect(card.n).toBe(a);
  });
});

describe('контакт из условий сделки и поля, скрытые правами', () => {
  it('устаревший контакт из условий не мешает шаблону без contact.*, шаблону с ними — понятный отказ', SLOW, async () => {
    // Контакт чужого контрагента (нашей организации) записан в условия сделки договора.
    strangerContact = (await createRecord({ objectTypeKey: 'contact', title: `${MARK} Чужой контакт`, counterpartyId: ours,
      data: {}, assigneeIds: [] }, owner.userId)).id;
    await pool.query(`INSERT INTO document_workflow_cases (record_id, account_id, contact_id) VALUES ($1, $2, $3)
      ON CONFLICT (record_id) DO UPDATE SET contact_id = EXCLUDED.contact_id`, [contract, await accountId(), strangerContact]);
    const plain = await previewEdition(contract, owner, { templateId });
    expect(plain.templateId).toBe(templateId);
    const withContact = await createDocxTemplate({ name: `${MARK} С контактом`, objectTypeKey: 'contract' },
      await buildDocx({ body: ['Контактное лицо: {{contact.name?}}'] }), 'С контактом.docx', owner.userId);
    try {
      await expect(previewEdition(contract, owner, { templateId: withContact.id }))
        .rejects.toMatchObject({ status: 400, message: expect.stringContaining('Без контакта') });
      // Явное «без контакта» — формируется.
      const none = await previewEdition(contract, owner, { templateId: withContact.id, contactId: null });
      expect(none.fields.find((f) => f.key === 'contact.name')?.state).toBe('empty');
    } finally {
      await updateTemplateSettings(withContact.id, { isActive: false });
      await pool.query('UPDATE document_workflow_cases SET contact_id = NULL WHERE record_id = $1', [contract]);
    }
  });

  it('поле карточки, скрытое правами, — «скрыто правами», а не «не заполнено»', SLOW, async () => {
    const acc = await accountId();
    secretTypeId = Number((await pool.query(`INSERT INTO object_types (account_id, key, name, base) VALUES ($1, $2, $2, 'task')
      RETURNING id`, [acc, `${MARK.toLowerCase()}_secret`])).rows[0].id);
    await pool.query(`INSERT INTO field_permissions (account_id, object_type_id, field_key, role, can_view, can_edit)
      VALUES ($1, $2, 'subject', 'member', false, false)`, [acc, secretTypeId]);
    const secret = (await createRecord({ objectTypeKey: `${MARK.toLowerCase()}_secret`, title: `${MARK} секрет`,
      data: { subject: 'сопровождение 1С' }, assigneeIds: [member.userId] }, owner.userId)).id;
    const loaded = await loadSource(secret, member, { edition: 1 });
    expect(loaded.values.get('contract.subject') ?? null).toBeNull();
    expect(loaded.hidden.has('contract.subject')).toBe(true);
  });
});

describe('старые генераторы не видят шаблоны Word и редакции', () => {
  it('шаблона Word нет в списке текстовых шаблонов', SLOW, async () => {
    expect((await listTemplates('contract')).map((t) => t.id)).not.toContain(templateId);
    expect((await listTemplates()).map((t) => t.id)).not.toContain(templateId);
  });

  it('текстовое формирование по шаблону Word — отказ, а не пустой документ', SLOW, async () => {
    await expect(generateDocument(contract, templateId, owner.userId, owner)).rejects.toMatchObject({ status: 400 });
  });

  it('Word окна сделки по шаблону .docx — «шаблон не найден», а не пустой файл', SLOW, async () => {
    await expect(generateWord(contract, templateId, owner)).rejects.toMatchObject({ status: 404 });
  });

  it('редакции договора по шаблону не дублируются в списке документов карточки', SLOW, async () => {
    const docs = await listDocuments(contract, owner);
    const editions = (await pool.query('SELECT id FROM documents WHERE record_id = $1 AND edition IS NOT NULL', [contract])).rows
      .map((r) => Number(r.id));
    expect(editions.length).toBeGreaterThan(0);
    expect(docs.some((d) => editions.includes(Number(d.id)))).toBe(false);
  });
});

describe('сверка экземпляра клиента', () => {
  async function attach(buf: Buffer, name: string): Promise<number> {
    const stored = await putFile(buf);
    return Number((await pool.query(`INSERT INTO record_attachments (account_id, record_id, filename, size_bytes, storage_key, sha256, source)
      VALUES ($1, $2, $3, $4, $5, $6, 'upload') RETURNING id`, [await accountId(), contract, name, stored.size, stored.storageKey, stored.sha256])).rows[0].id);
  }

  it('сформированный договор — «соответствует» своей редакции', SLOW, async () => {
    const [line] = await documentLines(contract, owner);
    const latest = line!.editions[line!.editions.length - 1]!;
    const result = await runComparison(contract, owner, { attachmentId: latest.attachmentId! });
    expect(result.verdict).toBe('match');
    expect(result.documentId).not.toBeNull();
  });

  it('правка клиента — «есть отличия», результат хранится и попадает в ленту', SLOW, async () => {
    // Экземпляр клиента: тот же договор, но срок оплаты он переписал под себя.
    const client = await buildDocx({ body: BODY.map((p) => p
      .replace('10 рабочих дней с даты выставления счёта', '45 рабочих дней с даты подписания акта')
      .replace(/\{\{doc\.number\}\}/, `${SERIES}-001/${YY}`)
      .replace(/\{\{[^}]+\}\}/g, 'значение')) });
    const result = await runComparison(contract, owner, { attachmentId: await attach(client, 'от клиента.docx') });
    expect(result.verdict).toBe('differs');
    const feed = await pool.query(`SELECT 1 FROM record_actions WHERE record_id = $1 AND payload->>'kind' = 'document_compared'`, [contract]);
    expect(feed.rowCount).toBeGreaterThan(1);
  });

  it('наблюдателю сверка отказывает словами про сверку, а не про формирование', SLOW, async () => {
    const ole = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(64)]);
    await expect(runComparison(contract, member, { attachmentId: await attach(ole, 'наблюдатель.doc') }))
      .rejects.toMatchObject({ status: 403, message: expect.stringContaining('Сверять') });
  });

  it('скан или .doc — «сверка невозможна» с причиной', SLOW, async () => {
    const ole = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(64)]);
    const result = await runComparison(contract, owner, { attachmentId: await attach(ole, 'старый.doc') });
    expect(result.verdict).toBe('impossible');
  });
});

/**
 * Жучок №202: шаблон загружают с видом «Договор» (так по умолчанию), а у
 * сделки было «Для типа «Сделка» шаблонов документов нет».
 */
describe('шаблон договора — и для сделки', () => {
  it('виден в списке сделки, предпросмотр по сделке собирается; номер не повторяет набранный у договора', SLOW, async () => {
    const series = `D${Date.now() % 100000}`;
    deal = (await createRecord({ objectTypeKey: 'deal', title: `${MARK} сделка`, counterpartyId: party,
      data: { amount: 50000, next_action: 'Проверить документы' }, assigneeIds: [owner.userId] }, owner.userId)).id;
    typed = (await createRecord({ objectTypeKey: 'contract', title: `${MARK} набран руками`, counterpartyId: party,
      data: {}, assigneeIds: [owner.userId] }, owner.userId)).id;
    await pool.query('UPDATE records SET data = data || $2::jsonb WHERE id = $1', [typed, JSON.stringify({ number: `${series}-005/${YY}` })]);
    const template = await createDocxTemplate({ name: `${MARK} Договор по сделке`, objectTypeKey: 'contract',
      settings: { series, numberRule: '{серия}-{seq:3}/{yy}' } },
      await buildDocx({ body: ['ДОГОВОР № {{doc.number}}', 'Заказчик: {{party.name}}'] }), 'По сделке.docx', owner.userId);
    expect((await listDocxTemplates('deal')).map((t) => t.id)).toContain(template.id);
    expect((await listDocxTemplates('task')).map((t) => t.id)).not.toContain(template.id);
    const preview = await previewEdition(deal, owner, { templateId: template.id });
    expect(preview.canGenerate).toBe(true);
    expect(preview.number).toEqual({ value: `${series}-006/${YY}`, fromCard: false });
    await updateTemplateSettings(template.id, { isActive: false });
  });
});

describe('шаблон из вложения', () => {
  it('без доступа к записи вложение в шаблон не превращается', SLOW, async () => {
    const outsider: Viewer = { userId: member.userId, role: 'member', isStaff: true };
    await pool.query(`DELETE FROM record_assignees WHERE record_id = $1 AND user_id = $2`, [contract, member.userId]);
    const att = Number((await pool.query(`SELECT id FROM record_attachments WHERE record_id = $1 AND source = 'generated' ORDER BY id LIMIT 1`,
      [contract])).rows[0].id);
    await expect(templateFromAttachment(att, { name: `${MARK} Из вложения` }, outsider)).rejects.toMatchObject({ status: 404 });
  });

  it('файл шаблона переживает удаление вложения, из которого он сделан', SLOW, async () => {
    const att = (await pool.query(`SELECT id, storage_key FROM record_attachments WHERE record_id = $1 AND source = 'upload'
      AND filename = 'от клиента.docx'`, [contract])).rows[0];
    const template = await templateFromAttachment(Number(att.id), { name: `${MARK} Из вложения` }, owner);
    expect(template.current?.version).toBe(1);
    // По этому признаку исходный файл версии отдаётся только администратору.
    expect((await listTemplateVersions(template.id))[0]?.source).toBe('attachment');
    await pool.query('DELETE FROM document_comparisons WHERE attachment_id = $1', [att.id]);
    await pool.query('DELETE FROM record_attachments WHERE id = $1', [att.id]);
    await dropUnreferenced([att.storage_key]);
    expect(await exists(att.storage_key)).toBe(true);
  });
});
