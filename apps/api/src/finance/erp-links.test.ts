import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { pool, runWithAccount, type Db } from '../db.js';
import type { OnecMoneyRecord } from '../integrations/onec.js';
import type { CalendarItem } from './calendar-model.js';
import type { DebtRow } from './debts-model.js';
import { enrichCalendarItems, enrichDebtsRows, enrichMoneyPayments, normalizePartyName } from './erp-links.js';
import type { MoneyPayment } from './money-details.js';

const SLOW = { timeout: 30_000 };
const MARK = `ERP-LINK-${Date.now()}`;
const ref = (n: number) => `bbbbbbbb-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('normalizePartyName', () => {
  it('нормализует регистр и пробелы и отсеивает заглушки 1С', () => {
    expect(normalizePartyName('  ООО   «Ромашка» ')).toBe('ооо «ромашка»');
    expect(normalizePartyName('Контрагент не указан')).toBeNull();
    expect(normalizePartyName('Без названия в 1С')).toBeNull();
    expect(normalizePartyName('')).toBeNull();
  });
});

describe('finance ERP links: устойчивость при сбое БД', () => {
  const brokenDb: Db = {
    query: vi.fn(async () => { throw new Error('db offline'); }),
  };

  it('никогда не роняет отчёт долгов, календаря и расшифровки платежей при ошибке БД', async () => {
    const debts: DebtRow[] = [{ side: 'receivable', group: 'customers', ref: ref(1), title: 'ООО Тест', amount: 100, byAge: [100, 0, 0, 0] }];
    const items: CalendarItem[] = [{
      ref: ref(2), kind: 'income', number: '10', date: '2026-05-01', partyRef: ref(1), party: 'ООО Тест',
      due: '2026-05-10', amount: 100, overdueDays: 0, undated: false, prepaid: false,
    }];
    const rec: OnecMoneyRecord = {
      date: '2026-05-01T10:00:00', document: { ref: ref(3), type: 'Document_ПоступлениеНаСчет' },
      itemRef: null, place: { ref: null, kind: 'bank' }, party: { ref: ref(1), catalog: 'Catalog_Контрагенты' },
      scenarioRef: null, income: 100, outcome: 0,
    };
    const payment: MoneyPayment = {
      date: '2026-05-01', month: '2026-05', document: 'Поступление на счет', party: 'ООО Тест',
      partyKind: 'Контрагент', account: 'Сбербанк', item: 'Оплата', amount: 100,
    };

    expect(await enrichDebtsRows(1, debts, brokenDb)).toEqual(debts);
    expect(await enrichCalendarItems(1, items, brokenDb)).toEqual(items);
    expect(await enrichMoneyPayments(1, [{ record: rec, payment }], brokenDb)).toEqual([payment]);
  });
});

describe('finance ERP links: интеграция с PostgreSQL (RLS + document_workflow_external_documents)', () => {
  let accId = 0;
  let cpDirectId = 0;
  let cpByNameId = 0;
  let cpDeletedId = 0;
  let dealId = 0;
  const sourceKey = `test-finance-links-${Date.now()}`;
  const cpDirectRef = ref(101);
  const cpDeletedRef = ref(102);
  const invRef = ref(201);
  const invNumRef = ref(202);
  const payRef = ref(301);
  const createdRecordIds: number[] = [];

  beforeAll(async () => {
    accId = Number((await pool.query('SELECT id FROM accounts ORDER BY id LIMIT 1')).rows[0].id);
    await runWithAccount(accId, async () => {
      const types = (await pool.query<{ id: number; key: string }>(
        `SELECT id, key FROM object_types WHERE account_id = $1 AND key IN ('counterparty', 'contract', 'deal')`,
        [accId],
      )).rows;
      const cpTypeId = types.find((t) => t.key === 'counterparty')!.id;
      const caseTypeId = (types.find((t) => t.key === 'contract') ?? types.find((t) => t.key === 'deal'))!.id;

      const insertRecord = async (objectTypeId: number, title: string, data: Record<string, unknown>, counterpartyId: number | null = null, deleted = false) => {
        const id = Number((await pool.query(
          `INSERT INTO records (account_id, object_type_id, title, counterparty_id, data, deleted_at)
           VALUES ($1, $2, $3, $4, $5::jsonb, $6) RETURNING id`,
          [accId, objectTypeId, title, counterpartyId, JSON.stringify(data), deleted ? new Date().toISOString() : null],
        )).rows[0].id);
        createdRecordIds.push(id);
        return id;
      };

      cpDirectId = await insertRecord(cpTypeId, `${MARK} Альфа`, { inn: '7707083893' });
      cpByNameId = await insertRecord(cpTypeId, `${MARK} Бета`, { legal_name: `ООО ${MARK} Бета Полное` });
      cpDeletedId = await insertRecord(cpTypeId, `${MARK} Удалённый`, {}, null, true);
      dealId = await insertRecord(caseTypeId, `${MARK} Договор №1`, {}, cpDirectId);

      // Счёт 1С, привязанный к договору и контрагенту по Ref_Key
      await pool.query(
        `INSERT INTO document_workflow_external_documents
          (account_id, provider, source_key, kind, external_id, record_id, counterparty_id, number, issued_at, state, payload)
         VALUES
          ($1, 'onec', $2, 'invoice', $3, $4, $5, $6, '2026-04-15', 'posted', $7::jsonb),
          ($1, 'onec', $2, 'invoice', $8, $4, $5, $9, '2026-04-20', 'posted', $10::jsonb),
          ($1, 'onec', $2, 'payment', $11, $4, $5, 'П-1', '2026-04-21', 'posted', $12::jsonb),
          ($1, 'onec', $2, 'invoice', $13, NULL, $14, 'У-1', '2026-04-22', 'posted', $15::jsonb)`,
        [
          accId, sourceKey, invRef, dealId, cpDirectId, `${MARK}-INV-1`,
          JSON.stringify({ counterpartyRef: cpDirectRef, counterpartyName: `${MARK} Альфа` }),
          ref(299), `${MARK}-INV-BY-NUM`,
          JSON.stringify({ counterpartyRef: cpDirectRef }),
          `${payRef}:1`,
          JSON.stringify({ paymentRef: payRef, counterpartyRef: cpDirectRef }),
          ref(298), cpDeletedId,
          JSON.stringify({ counterpartyRef: cpDeletedRef }),
        ],
      );
    });
  }, 30_000);

  afterAll(async () => {
    if (!accId) return;
    await runWithAccount(accId, async () => {
      await pool.query(
        `DELETE FROM document_workflow_external_documents WHERE account_id = $1 AND source_key = $2`,
        [accId, sourceKey],
      );
      if (createdRecordIds.length > 0) {
        await pool.query(`DELETE FROM records WHERE account_id = $1 AND id = ANY($2::bigint[])`, [accId, createdRecordIds]);
      }
    });
  }, 30_000);

  it('обогащает долги по counterpartyRef и названию, игнорируя удалённые и несопоставленные карточки', SLOW, async () => {
    await runWithAccount(accId, async () => {
      const enriched = await enrichDebtsRows(accId, [
        { side: 'receivable', group: 'customers', ref: cpDirectRef, title: 'Любое имя 1С', amount: 500, byAge: [500, 0, 0, 0] },
        { side: 'receivable', group: 'customers', ref: ref(999), title: `ООО ${MARK} Бета Полное`, amount: 300, byAge: [300, 0, 0, 0] },
        { side: 'payable', group: 'suppliers', ref: cpDeletedRef, title: `${MARK} Удалённый`, amount: 200, byAge: [200, 0, 0, 0] },
        { side: 'payable', group: 'suppliers', ref: null, title: 'Контрагент не указан', amount: 100, byAge: [100, 0, 0, 0] },
      ]);
      expect(enriched[0]).toMatchObject({ counterpartyId: cpDirectId, caseId: dealId });
      expect(enriched[1]).toMatchObject({ counterpartyId: cpByNameId, caseId: null });
      expect(enriched[2]).toMatchObject({ counterpartyId: null, caseId: null });
      expect(enriched[3]).toMatchObject({ counterpartyId: null, caseId: null });
    });
  });

  it('обогащает счета календаря по external_id, по номеру+дате и по контрагенту', SLOW, async () => {
    await runWithAccount(accId, async () => {
      const base: Omit<CalendarItem, 'ref' | 'number' | 'date' | 'partyRef' | 'party' | 'kind'> = {
        due: '2026-05-01', amount: 1000, overdueDays: 0, undated: false, prepaid: false,
      };
      const enriched = await enrichCalendarItems(accId, [
        { ...base, kind: 'income', ref: invRef.toUpperCase(), number: 'OTHER', date: '2026-04-15', partyRef: null, party: 'Клиент' },
        { ...base, kind: 'income', ref: invNumRef, number: `${MARK}-INV-BY-NUM`, date: '2026-04-20', partyRef: null, party: 'Клиент' },
        { ...base, kind: 'outcome', ref: ref(888), number: 'SUP-1', date: '2026-04-25', partyRef: null, party: `${MARK} Бета` },
        { ...base, kind: 'outcome', ref: ref(889), number: 'SUP-2', date: '2026-04-25', partyRef: null, party: 'Неизвестный поставщик' },
      ]);
      expect(enriched[0]).toMatchObject({ caseId: dealId, counterpartyId: cpDirectId });
      expect(enriched[1]).toMatchObject({ caseId: dealId, counterpartyId: cpDirectId });
      expect(enriched[2]).toMatchObject({ caseId: null, counterpartyId: cpByNameId });
      expect(enriched[3]).toMatchObject({ caseId: null, counterpartyId: null });
    });
  });

  it('обогащает платежи по paymentRef и контрагенту, не сопоставляя сотрудников', SLOW, async () => {
    await runWithAccount(accId, async () => {
      const makeRec = (docRef: string | null, partyRef: string | null, catalog: OnecMoneyRecord['party']['catalog']): OnecMoneyRecord => ({
        date: '2026-04-21T10:00:00',
        document: { ref: docRef, type: 'Document_ПоступлениеНаСчет' },
        itemRef: null,
        place: { ref: null, kind: 'bank' },
        party: { ref: partyRef, catalog },
        scenarioRef: null,
        income: 100,
        outcome: 0,
      });
      const makePay = (party: string, partyKind: string | null): MoneyPayment => ({
        date: '2026-04-21', month: '2026-04', document: 'Поступление на счет', party, partyKind, account: 'Банк', item: 'Оплата', amount: 100,
      });
      const enriched = await enrichMoneyPayments(accId, [
        { record: makeRec(payRef, cpDirectRef, 'Catalog_Контрагенты'), payment: makePay('Альфа', 'Контрагент') },
        { record: makeRec(ref(777), null, 'Catalog_Контрагенты'), payment: makePay(`${MARK} Бета`, 'Контрагент') },
        { record: makeRec(ref(778), null, 'Catalog_Сотрудники'), payment: makePay(`${MARK} Бета`, 'Сотрудник') },
      ]);
      expect(enriched[0]).toMatchObject({ caseId: dealId, counterpartyId: cpDirectId });
      expect(enriched[1]).toMatchObject({ caseId: null, counterpartyId: cpByNameId });
      // Сотрудник с совпадающим именем не должен линковаться как контрагент!
      expect(enriched[2]).toMatchObject({ caseId: null, counterpartyId: null });
    });
  });
});
