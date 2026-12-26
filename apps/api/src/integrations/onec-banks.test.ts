import { describe, expect, it } from 'vitest';
import { bankDetailsByInn } from './onec-banks.js';
import type { OnecParty } from './onec.js';

const P1 = 'aaaaaaaa-0000-4000-8000-000000000001';
const P2 = 'aaaaaaaa-0000-4000-8000-000000000002';
const BANK = 'bbbbbbbb-0000-4000-8000-000000000001';
const party = (ref: string, inn: string, preferred = ''): OnecParty => ({
  Ref_Key: ref, DataVersion: '', DeletionMark: false, IsFolder: false, Description: '', НаименованиеПолное: '',
  ИНН: inn, КПП: '', РегистрационныйНомер: '', Недействителен: false, ЮридическоеФизическоеЛицо: '', БанковскийСчетПоУмолчанию_Key: preferred,
});
const account = (ref: string, owner: string, number: string, extra: Record<string, unknown> = {}) => ({
  Ref_Key: ref, DeletionMark: false, Owner: owner, Owner_Type: 'StandardODATA.Catalog_Контрагенты',
  НомерСчета: number, Банк_Key: BANK, Недействителен: false, ...extra,
});
const banks = [{ Ref_Key: BANK, DeletionMark: false, Code: '044525108', Description: 'АО "МСП БАНК"', КоррСчет: '30101810200000000108' }];
const A1 = 'cccccccc-0000-4000-8000-000000000001';
const A2 = 'cccccccc-0000-4000-8000-000000000002';

describe('банковские реквизиты из 1С', () => {
  it('берёт единственный действующий счёт', () => {
    const map = bankDetailsByInn([party(P1, '7700000016')], [account(A1, P1, '40702810100000000001')], banks);
    expect(map.get('7700000016')).toEqual({ bank_name: 'АО "МСП БАНК"', bank_bik: '044525108', bank_account: '40702810100000000001', bank_corr: '30101810200000000108' });
  });

  it('из нескольких счетов берёт только отмеченный по умолчанию', () => {
    const accounts = [account(A1, P1, '40702810100000000001'), account(A2, P1, '40702810100000000002')];
    expect(bankDetailsByInn([party(P1, '7700000016')], accounts, banks).size).toBe(0);
    expect(bankDetailsByInn([party(P1, '7700000016', A2)], accounts, banks).get('7700000016')?.bank_account).toBe('40702810100000000002');
  });

  it('пропускает недействительные счета и разные счета у одного ИНН', () => {
    expect(bankDetailsByInn([party(P1, '7700000016')], [account(A1, P1, '40702810100000000001', { Недействителен: true })], banks).size).toBe(0);
    const twoCards = [party(P1, '7700000016'), party(P2, '7700000016')];
    expect(bankDetailsByInn(twoCards, [account(A1, P1, '40702810100000000001'), account(A2, P2, '40702810100000000002')], banks).size).toBe(0);
  });
});
