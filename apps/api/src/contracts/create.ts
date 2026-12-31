// Создание типового договора (NDA, партнёрский) одним действием.
//
// Человек вводит ИНН и БИК, сервер: сверяет организацию с ЕГРЮЛ (DaData),
// находит или заводит карточку контрагента, создаёт карточку договора,
// связывает её со сделкой и формирует .docx по шаблону — при формировании
// договор получает номер в реестре (register.ts). Каждый шаг идёт под правами
// создающего и теми же функциями, что и ручная работа с карточками: создать
// договор «в обход» прав на тип или на контрагента этим путём нельзя.
//
// Порядок выбран так, чтобы отказ не оставлял мусора: всё, что можно проверить
// (права, вход, ЕГРЮЛ, файл шаблона, сделка), проверяется до первой записи.
// Номер выдаётся последним — только когда документ правда формируется: договор,
// которому не хватило реквизитов, остаётся черновиком без номера, и номер не
// «сгорает».

import { z } from 'zod';
import {
  accessPersonsText, CONTRACT_KINDS, CONTRACT_KIND_KEYS, CONTRACT_STUB_WARNING, PARTY_STATE_LABELS, isValidInn, partyStatePolicy, requisiteError, t,
  type ContractCreateResult, type ContractFormInfo, type ContractKindKey, type ContractPartyLookup, type PartyStateCode,
} from '@avateam/shared';
import { pool } from '../db.js';
import { accountTimezone } from '../metamodel.js';
import { can } from '../permissions.js';
import { createRecord, getRecord, isRecordAuditor, updateRecord, type Viewer } from '../records.js';
import { linkCreatedContract } from '../links.js';
import { OBSERVER_READ_ONLY } from '../record-rights.js';
import { finishRecordCreation, type CreationRecord } from '../records/creation-hook.js';
import { dadataConfigured } from '../integrations/dadata.js';
import { mergePartyFields, partyFields } from '../integrations/party-data.js';
import { generateEdition, previewEdition } from '../document-workflows/templates/editions.js';
import { dateInZone } from '../document-workflows/templates/ru-format.js';
import { assertContractTemplateReady, ensureContractTemplate } from './builtin-templates.js';
import { lookupBank, lookupParties, type FoundParty } from './party.js';
import { previewContractNumber } from './register.js';

export function contractError(message: string, status: number, code?: string): never {
  throw Object.assign(new Error(message), { status, ...(code ? { code } : {}) });
}

const id = z.number().int().positive().safe();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Дата договора — в виде ГГГГ-ММ-ДД').refine((v) => {
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}, 'Укажите существующую дату');
const requisite = (key: string) => z.string().trim().max(40).superRefine((value, ctx) => {
  const problem = requisiteError(key, value);
  if (problem) ctx.addIssue({ code: z.ZodIssueCode.custom, message: problem });
});

export const contractCreateSchema = z.object({
  kind: z.enum(CONTRACT_KIND_KEYS as [ContractKindKey, ...ContractKindKey[]],
    { error: `Вид договора — один из: ${CONTRACT_KIND_KEYS.join(', ')}` }),
  inn: requisite('inn').optional(),
  kpp: requisite('kpp').optional(),
  counterpartyId: id.optional(),
  dealId: id.optional(),
  docDate: isoDate.optional(),
  validUntil: isoDate.optional(),
  signer: z.string().trim().min(3).max(300).optional(),
  bankBik: requisite('bank_bik').optional(),
  bankAccount: requisite('bank_account').optional(),
  accessPersons: z.array(z.object({
    name: z.string().trim().min(3, 'ФИО лица с доступом — не короче трёх знаков').max(200),
    email: z.string().trim().max(200).email('Email лица с доступом указан неверно'),
  }).strict()).min(1).max(20).optional(),
  relatedNumber: z.string().trim().min(1).max(60).optional(),
  relatedDate: isoDate.optional(),
  confirmInactive: z.boolean().optional(),
  confirmUnverified: z.boolean().optional(),
}).strict()
  .refine((v) => v.inn || v.counterpartyId, { message: 'Укажите ИНН контрагента или карточку контрагента' })
  .refine((v) => v.kind !== 'nda' || (v.accessPersons?.length ?? 0) > 0,
    { message: 'NDA: укажите хотя бы одно лицо Стороны 2 с доступом к конфиденциальной информации (ФИО и email) — это п. 3 соглашения', path: ['accessPersons'] })
  .refine((v) => v.kind === 'nda' || (!v.accessPersons && !v.relatedNumber && !v.relatedDate),
    { message: 'Лица с доступом и партнёрское соглашение указываются только у NDA', path: ['accessPersons'] })
  .refine((v) => !!v.relatedNumber === !!v.relatedDate,
    { message: 'Партнёрское соглашение: укажите и номер, и дату — либо ни того, ни другого (тогда берётся последнее из реестра)', path: ['relatedNumber'] });
export type ContractCreateInput = z.infer<typeof contractCreateSchema>;

type Rec = { id: number; title: string; objectTypeKey: string; data: Record<string, unknown>; statusName?: string | null };

const str = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

function validCardKpp(data: Record<string, unknown> | undefined): string | undefined {
  const cardKpp = str(data?.kpp);
  return cardKpp && !requisiteError('kpp', cardKpp) ? cardKpp : undefined;
}

/** Создавать типовой договор вправе сотрудник с правом создания договоров. */
export async function mayCreateContract(viewer: Viewer): Promise<boolean> {
  return viewer.isStaff !== false && await can('contract', viewer.role, 'create');
}

async function requireCreator(viewer: Viewer): Promise<void> {
  if (!(await mayCreateContract(viewer))) contractError('Недостаточно прав: создание договоров вам не разрешено', 403);
}

/** Отказы DaData, после которых проверки просто нет: не настроена, недоступна, лимит, ключ отклонён. */
function dadataDown(error: unknown): string | null {
  const status = (error as { status?: number } | null)?.status;
  return status === 429 || status === 502 || status === 503 || status === 504
    ? (error as Error).message : null;
}

export type ContractPartyLookupWithCard = ContractPartyLookup & {
  /** Подписант, уже сохранённый в карточке контрагента (при открытии формы из карточки, #551). */
  savedSigner?: string | null;
};

/** Организации по ИНН для формы; с counterpartyId берёт КПП и подписанта карточки (#551). */
export async function partyLookup(
  inn: string,
  kpp: string | undefined,
  viewer: Viewer,
  counterpartyId?: number,
): Promise<ContractPartyLookupWithCard[]> {
  await requireCreator(viewer);
  let resolvedKpp = kpp?.trim() || undefined;
  let savedSigner: string | null | undefined;
  if (counterpartyId) {
    const card = await getRecord(counterpartyId, viewer) as Rec | null;
    if (card && card.objectTypeKey === 'counterparty') {
      const cardInn = str(card.data.inn);
      if (!cardInn || cardInn === inn) {
        if (!resolvedKpp) resolvedKpp = validCardKpp(card.data);
        savedSigner = str(card.data.signer) || null;
      }
    }
  }
  try {
    const found = (await lookupParties(inn, resolvedKpp)).map((item) => item.party);
    return savedSigner !== undefined ? found.map((item) => ({ ...item, savedSigner })) : found;
  } catch (error) {
    const down = dadataDown(error);
    if (down) contractError(`${down}. Проверить организацию по ЕГРЮЛ сейчас нельзя.`, 409, 'dadata_unavailable');
    throw error;
  }
}

export async function bankLookup(bic: string, viewer: Viewer) {
  await requireCreator(viewer);
  try {
    const bank = await lookupBank(bic);
    if (!bank) contractError(`Банк с БИК ${bic} не найден в справочнике Банка России — проверьте цифры`, 404);
    return bank;
  } catch (error) {
    const down = dadataDown(error);
    if (down) contractError(`${down}. Найти банк по БИК сейчас нельзя.`, 409, 'dadata_unavailable');
    throw error;
  }
}

/** Виды, следующий номер каждого и готовность DaData — то, что форма показывает до ввода ИНН. */
export async function contractFormInfo(viewer: Viewer): Promise<ContractFormInfo> {
  const today = dateInZone(new Date(), await accountTimezone());
  const kinds = await Promise.all(CONTRACT_KIND_KEYS.map(async (key) => ({
    key, label: CONTRACT_KINDS[key].label, stub: CONTRACT_KINDS[key].stub, nextNumber: await previewContractNumber(key, today),
  })));
  return { kinds, dadata: dadataConfigured(), canCreate: await mayCreateContract(viewer) };
}

/** Карточки контрагентов с этим ИНН (и КПП, если задан) — без фильтра прав: дубль заводить нельзя, даже если карточку не видно. */
async function cardsByInn(inn: string, kpp: string | undefined): Promise<number[]> {
  const rows = (await pool.query(`SELECT r.id FROM records r JOIN object_types ot ON ot.id = r.object_type_id
    WHERE ot.key = 'counterparty' AND r.deleted_at IS NULL AND r.data->>'inn' = $1
      AND ($2::text IS NULL OR COALESCE(r.data->>'kpp', '') IN ('', $2)) ORDER BY r.id`, [inn, kpp ?? null])).rows;
  return rows.map((r) => Number(r.id));
}

interface Party { card: Rec | null; inn: string; kpp: string | undefined }

/** Карточка контрагента: указанная явно или единственная с этим ИНН; null — заводить новую. */
async function resolveCard(input: ContractCreateInput, viewer: Viewer): Promise<Party> {
  if (input.counterpartyId) {
    const card = await getRecord(input.counterpartyId, viewer) as Rec | null;
    if (!card || card.objectTypeKey !== 'counterparty') contractError('Карточка контрагента не найдена', 404);
    const cardInn = str(card.data.inn);
    if (input.inn && cardInn && input.inn !== cardInn) {
      contractError(`В карточке контрагента указан другой ИНН (${cardInn}). Проверьте, тот ли контрагент выбран.`, 409, 'inn_mismatch');
    }
    const inn = cardInn || input.inn;
    if (!inn || !isValidInn(inn)) contractError('В карточке контрагента нет ИНН — укажите ИНН, чтобы проверить организацию по ЕГРЮЛ', 422);
    return { card, inn, kpp: input.kpp ?? validCardKpp(card.data) };
  }
  const inn = input.inn!;
  const ids = await cardsByInn(inn, input.kpp);
  if (ids.length > 1) {
    contractError(`У ИНН ${inn} несколько карточек контрагента (${ids.map((n) => `#${n}`).join(', ')}). `
      + 'Откройте нужную и создайте договор из неё либо объедините дубли.', 409, 'party_ambiguous');
  }
  if (!ids.length) return { card: null, inn, kpp: input.kpp };
  const card = await getRecord(ids[0]!, viewer) as Rec | null;
  if (!card) contractError(`Карточка контрагента с ИНН ${inn} уже есть, но вам недоступна — обратитесь к администратору`, 403);
  return { card, inn, kpp: input.kpp ?? validCardKpp(card.data) };
}

interface Verified { found: FoundParty | null; state: PartyStateCode | null; warnings: string[] }

/**
 * Сверка с ЕГРЮЛ и правило о недействующей организации (partyStatePolicy).
 * Проверить нельзя (DaData не настроена или недоступна) — это не «всё в
 * порядке»: договор создаётся только с явным confirmUnverified.
 */
async function verify(party: Party, input: ContractCreateInput): Promise<Verified> {
  let found: FoundParty[];
  try {
    found = await lookupParties(party.inn, party.kpp);
  } catch (error) {
    const down = dadataDown(error);
    if (!down) throw error;
    if (!input.confirmUnverified) {
      contractError(`${down}. Организация не проверена по ЕГРЮЛ: создать договор можно только с подтверждением.`, 409, 'party_unverified');
    }
    return { found: null, state: null, warnings: ['Организация не проверена по ЕГРЮЛ: DaData недоступна. Проверьте статус контрагента вручную.'] };
  }
  if (!found.length) contractError(`Организация с ИНН ${party.inn} не найдена в ЕГРЮЛ — проверьте ИНН и КПП`, 422, 'party_not_found');
  if (found.length > 1) {
    contractError(`У ИНН ${party.inn} несколько подразделений — укажите КПП: ${found.map((f) => f.party.kpp).filter(Boolean).join(', ')}`, 409, 'kpp_required');
  }
  const one = found[0]!;
  const policy = partyStatePolicy(one.party.state);
  if (policy.level === 'block') contractError(policy.message!, 422, 'party_liquidated');
  if (policy.level === 'confirm' && !input.confirmInactive) contractError(policy.message!, 409, 'party_inactive');
  return { found: one, state: one.party.state, warnings: policy.message ? [policy.message] : [] };
}

export interface BankFields { bank_bik?: string; bank_name?: string; bank_corr?: string; bank_account?: string }

/** Банк по БИК. Справочник недоступен — БИК и счёт всё равно сохраняем, название банка человек впишет в карточке. */
async function bankFields(input: ContractCreateInput, warnings: string[]): Promise<BankFields> {
  const fields: BankFields = {};
  if (input.bankAccount) fields.bank_account = input.bankAccount;
  if (!input.bankBik) return fields;
  fields.bank_bik = input.bankBik;
  try {
    const bank = await lookupBank(input.bankBik);
    if (!bank) contractError(`Банк с БИК ${input.bankBik} не найден в справочнике Банка России — проверьте цифры`, 422, 'bank_not_found');
    fields.bank_name = bank.name;
    if (bank.correspondentAccount) fields.bank_corr = bank.correspondentAccount;
    else warnings.push(t('У банка «{v0}» в справочнике не указан корр. счёт — проверьте реквизиты контрагента.', { v0: bank.name }));
    if (!bank.active) warnings.push(`Банк «${bank.name}» значится недействующим — проверьте реквизиты контрагента.`);
  } catch (error) {
    if (!dadataDown(error)) throw error;
    warnings.push('Банк по БИК не проверен: DaData недоступна. Название банка и корр. счёт заполните в карточке контрагента.');
  }
  return fields;
}

/**
 * Что записать в карточку контрагента. Реестр заполняет только пустое
 * (mergePartyFields): набранное руками не затирается. Статус в ЕГРЮЛ
 * обновляется всегда — он и есть результат проверки. Введённое в форме сейчас
 * (подписант, банк) главнее того, что лежало в карточке. При смене БИК
 * прежние название банка и корр. счёт очищаются, если не получены для нового
 * банка (#552).
 */
export function partyPatch(
  existing: Record<string, unknown>,
  verified: Verified,
  bank: BankFields,
  signer: string | undefined,
): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  if (verified.found) {
    const registry = partyFields(verified.found.raw);
    Object.assign(patch, mergePartyFields(existing, registry));
    if (registry.party_status) patch.party_status = registry.party_status;
    const { ceoPost, signerSuggestion, fullName } = verified.found.party;
    // В преамбулу — «Общество с ограниченной ответственностью «…»», а не прописные из реестра (party.ts, legalName).
    if (fullName && !str(existing.legal_name)) patch.legal_name = fullName;
    if (ceoPost && !str(existing.ceo_post)) patch.ceo_post = ceoPost;
    if (signerSuggestion && !str(existing.signer)) patch.signer = signerSuggestion;
  }
  if (signer && str(existing.signer) !== signer) patch.signer = signer;
  const bikChanged = Boolean(bank.bank_bik && str(existing.bank_bik) !== bank.bank_bik);
  for (const [key, value] of Object.entries(bank)) if (value && str(existing[key]) !== value) patch[key] = value;
  if (bikChanged) {
    if (!bank.bank_name && str(existing.bank_name)) patch.bank_name = '';
    if (!bank.bank_corr && str(existing.bank_corr)) patch.bank_corr = '';
  }
  return patch;
}

async function saveParty(party: Party, verified: Verified, bank: BankFields, input: ContractCreateInput,
  viewer: Viewer): Promise<{ id: number; title: string; created: boolean }> {
  if (!party.card) {
    if (!verified.found) {
      contractError('Без проверки по ЕГРЮЛ договор создаётся только по существующей карточке контрагента: названия и реквизитов взять неоткуда', 422, 'party_card_required');
    }
    if (!(await can('counterparty', viewer.role, 'create'))) contractError('Недостаточно прав: создание контрагентов вам не разрешено', 403);
    const data = { ...partyPatch({}, verified, bank, input.signer), inn: party.inn };
    const created = await createRecord({ objectTypeKey: 'counterparty', title: verified.found.party.shortName, data, assigneeIds: [] }, viewer.userId) as Rec;
    return { id: created.id, title: created.title, created: true };
  }
  const patch = partyPatch(party.card.data, verified, bank, input.signer);
  if (!str(party.card.data.inn)) patch.inn = party.inn;
  if (Object.keys(patch).length) {
    if (!(await can('counterparty', viewer.role, 'edit')) || await isRecordAuditor(party.card.id, viewer.userId)) {
      contractError('Реквизиты контрагента нужно дополнить, а править его карточку вам не разрешено — обратитесь к администратору', 403);
    }
    await updateRecord(party.card.id, { data: patch }, viewer.userId);
  }
  return { id: party.card.id, title: party.card.title, created: false };
}

interface Related { number: string; date: string; fromRegister: boolean }

/**
 * Партнёрское соглашение, на которое ссылается п. 6 NDA. Указано в запросе —
 * берём его; нет — последнее партнёрское соглашение этого контрагента (по ИНН) из
 * реестра. Нет и его — отказ до первой записи: NDA без этой ссылки не сформируется.
 */
async function relatedAgreement(input: ContractCreateInput, inn: string): Promise<Related> {
  if (input.relatedNumber && input.relatedDate) return { number: input.relatedNumber, date: input.relatedDate, fromRegister: false };
  const row = (await pool.query(`SELECT number, to_char(doc_date, 'YYYY-MM-DD') AS date FROM contract_register
    WHERE kind = 'partner' AND party_inn = $1 ORDER BY doc_date DESC, id DESC LIMIT 1`, [inn])).rows[0];
  if (!row) {
    contractError(`У контрагента с ИНН ${inn} нет партнёрского договора в реестре. NDA ссылается на него (п. 6): `
      + 'укажите номер и дату партнёрского соглашения.', 422, 'related_agreement_required');
  }
  return { number: String(row.number), date: String(row.date), fromRegister: true };
}

async function requireDeal(dealId: number | undefined, viewer: Viewer): Promise<void> {
  if (!dealId) return;
  const deal = await getRecord(dealId, viewer) as Rec | null;
  if (!deal || deal.objectTypeKey !== 'deal') contractError('Сделка не найдена', 404);
  if (await isRecordAuditor(dealId, viewer.userId)) contractError(OBSERVER_READ_ONLY, 403);
}

async function documentOf(documentId: number): Promise<string> {
  return String((await pool.query('SELECT name FROM documents WHERE id = $1', [documentId])).rows[0]?.name ?? 'Договор.docx');
}

export async function createContract(raw: unknown, viewer: Viewer): Promise<ContractCreateResult> {
  await requireCreator(viewer);
  const input = contractCreateSchema.parse(raw);
  const docDate = input.docDate ?? dateInZone(new Date(), await accountTimezone());
  if (input.validUntil && input.validUntil < docDate) contractError('Срок действия раньше даты договора — проверьте даты', 400);
  const def = CONTRACT_KINDS[input.kind];
  // Файл шаблона на месте и шаблон не выключен? Узнаём до первой записи (#553) —
  // иначе останутся лишний контрагент и карточка договора без документа.
  await assertContractTemplateReady(input.kind);
  await requireDeal(input.dealId, viewer);
  const party = await resolveCard(input, viewer);
  const verified = await verify(party, input);
  const warnings = [...verified.warnings];
  if (def.stub) warnings.push(CONTRACT_STUB_WARNING);
  const related = input.kind === 'nda' ? await relatedAgreement(input, party.inn) : null;
  if (related?.fromRegister) {
    warnings.push(`П. 6 ссылается на партнёрское соглашение № ${related.number} от ${related.date.split('-').reverse().join('.')} — `
      + 'последнее из реестра по этому контрагенту. Проверьте, что это то соглашение.');
  }
  const bank = await bankFields(input, warnings);
  // Подготавливаем и повторно проверяем активность шаблона ДО создания карточек (#553).
  const template = await ensureContractTemplate(input.kind, viewer.userId);
  const counterparty = await saveParty(party, verified, bank, input, viewer);
  const contractInput: CreationRecord = { objectTypeKey: 'contract', title: `${def.titlePrefix} — ${counterparty.title}`,
    counterpartyId: counterparty.id, data: { kind: def.kindValue, ...(input.validUntil ? { end: input.validUntil, auto_lifecycle: true } : {}),
      ...(input.accessPersons ? { access_persons: accessPersonsText(input.accessPersons) } : {}),
      ...(related ? { related_number: related.number, related_date: related.date } : {}) },
    assigneeIds: [viewer.userId] };
  const dealId = input.dealId;
  if (dealId) contractInput[finishRecordCreation] = (db, id) => linkCreatedContract(db, dealId, id, viewer);
  const contract = await createRecord(contractInput, viewer.userId) as Rec;

  const edition = { templateId: template.id, docDate, contactId: null };
  const preview = await previewEdition(contract.id, viewer, edition);
  let document: ContractCreateResult['document'] = null;
  const missing = [...preview.missing, ...preview.hidden.map((label) => `${label} (скрыто правами)`)];
  if (preview.canGenerate) {
    const made = await generateEdition(contract.id, viewer, { ...edition, templateVersionId: preview.templateVersionId });
    // Номер выдан реестром строкой раньше, значит и строка есть; пустой снимок — не штатный путь. Документ уже сформирован, поэтому не отказ, а предупреждение.
    if (!made.contractTemplate) warnings.push('Редакция шаблона не записана в реестр договоров — сообщите администратору.');
    document = { documentId: made.documentId, attachmentId: made.attachmentId, filename: await documentOf(made.documentId),
      downloadUrl: `/api/attachments/${made.attachmentId}/download`, template: made.contractTemplate };
  } else {
    warnings.push('Документ не сформирован: заполните недостающее и нажмите «Сформировать» в карточке договора — тогда же договор получит номер.');
  }
  if (document && !(await partyHasBank(counterparty.id))) {
    warnings.push('У контрагента не заполнены банковские реквизиты — в договоре они пустые.');
  }
  const fresh = await getRecord(contract.id, viewer) as Rec | null;
  return {
    contract: { id: contract.id, title: contract.title, number: str(fresh?.data.number) || null, kind: input.kind, statusName: fresh?.statusName ?? null },
    counterparty, document, missing, warnings,
    party: { state: verified.state, stateLabel: verified.state ? PARTY_STATE_LABELS[verified.state] : 'Не проверено',
      active: verified.state === 'ACTIVE', verified: !!verified.found },
  };
}

async function partyHasBank(counterpartyId: number): Promise<boolean> {
  const row = (await pool.query(`SELECT data->>'bank_account' AS account, data->>'bank_bik' AS bik FROM records WHERE id = $1`, [counterpartyId])).rows[0];
  return !!str(row?.account) && !!str(row?.bik);
}
