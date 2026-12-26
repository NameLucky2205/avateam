import { describe, expect, it, vi } from 'vitest';
import { OnecReader, type OnecDocumentSource } from './onec.js';
import {
  formatOnecConfigError,
  getOnecConnectionStatus,
  normalizeOnecDocument,
  ONEC_NOT_CONFIGURED_MESSAGE,
  onecReaderFor,
  saveOnecSnapshot,
} from './onec-documents.js';
import type { Db } from '../db.js';

const id = 'aaaaaaaa-0000-4000-8000-000000000001';
const contractId = 'bbbbbbbb-0000-4000-8000-000000000002';
const config = { baseUrl: 'https://1cfresh.com/a/sbm/123/odata/standard.odata', username: 'test', password: 'secret' };
const env = { ONEC_ACCOUNT_ID: '1', ONEC_BASE_URL: config.baseUrl, ONEC_USERNAME: config.username, ONEC_PASSWORD: config.password };
const row = (data: Record<string, unknown> = {}): OnecDocumentSource => ({ Ref_Key: id, DeletionMark: false, ...data });
const sourceKey = 'a'.repeat(64);

describe('1C document connection isolation', () => {
  it('requires explicit account assignment and does not expose credentials or URLs', () => {
    expect(getOnecConnectionStatus(1, {})).toMatchObject({ configured: false, status: 'not_configured' });
    expect(getOnecConnectionStatus(2, env)).toMatchObject({ configured: false, status: 'account_mismatch', sourceKey: null });
    const status = getOnecConnectionStatus(1, env);
    expect(status).toMatchObject({ configured: true, status: 'configured', missing: [] });
    expect(status.sourceKey).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(status)).not.toContain('secret');
    expect(JSON.stringify(status)).not.toContain('1cfresh');
  });

  it('treats unsafe and malformed connection configuration as unavailable', () => {
    expect(getOnecConnectionStatus(1, { ...env, ONEC_BASE_URL: 'https://example.com/' })).toMatchObject({ configured: false, status: 'invalid_configuration' });
    expect(getOnecConnectionStatus(1, { ...env, ONEC_ACCOUNT_ID: '1.0' })).toMatchObject({ configured: false, status: 'invalid_configuration' });
  });

  it('localizes unconfigured connection error to Russian and deduplicates repeated wrapper text (C2C-03)', () => {
    expect(() => onecReaderFor(2, env)).toThrow(ONEC_NOT_CONFIGURED_MESSAGE);
    expect(() => onecReaderFor(1, {})).toThrow(ONEC_NOT_CONFIGURED_MESSAGE);
    expect(formatOnecConfigError(new Error('1C connection is not assigned to this account'))).toBe(ONEC_NOT_CONFIGURED_MESSAGE);
    expect(formatOnecConfigError(new Error(ONEC_NOT_CONFIGURED_MESSAGE))).toBe(ONEC_NOT_CONFIGURED_MESSAGE);
    expect(formatOnecConfigError(new Error('нет настроек'))).toBe(`${ONEC_NOT_CONFIGURED_MESSAGE}: нет настроек`);
  });
});

describe('1C document snapshot reader', () => {
  it('reads every short page, pins the origin and preserves explicit references', async () => {
    const second = row({ Ref_Key: contractId });
    const responses = ['2', { value: [row()], 'odata.nextLink': 'https://example.com/' }, { value: [second] }, '2'];
    const fetcher = vi.fn(async () => {
      const next = responses.shift();
      if (next === undefined) throw Error('Unexpected request');
      return new Response(typeof next === 'string' ? next : JSON.stringify(next));
    });
    expect(await new OnecReader(config, fetcher as typeof fetch).contracts()).toHaveLength(2);
    const calls = fetcher.mock.calls as unknown as Array<[URL, RequestInit]>;
    expect(calls[2]![0].searchParams.get('$skip')).toBe('1');
    expect(calls.every(([url, request]) => url.hostname === '1cfresh.com' && request.method === 'GET' && request.redirect === 'error')).toBe(true);
    expect(calls[0]![0].searchParams.get('$filter')).toBe('DeletionMark eq false');
  });

  it('rejects incomplete, duplicate, deleted and changing snapshots', async () => {
    for (const responses of [
      ['2', { value: [row()] }, { value: [] }],
      ['2', { value: [row(), row()] }],
      ['1', { value: [row({ DeletionMark: true })] }],
      ['1', { value: [row()] }, '2'],
      ['20001'],
    ]) {
      const fetcher = vi.fn(async () => { const next = responses.shift(); return new Response(typeof next === 'string' ? next : JSON.stringify(next)); });
      await expect(new OnecReader(config, fetcher as typeof fetch).invoices()).rejects.toThrow();
    }
  });
});

describe('1C document facts', () => {
  it('uses exact Ref_Key relations and never infers payment, currency or due date', () => {
    const doc = normalizeOnecDocument('invoice', row({
      Number: '000123', Date: '2026-10-08T00:00:00', ДоговорКонтрагента_Key: contractId,
      СуммаДокумента: '1234.50', Posted: true, ДатаОплаты: '2026-10-08T00:00:00',
      Валюта_Key: 'cccccccc-0000-4000-8000-000000000003',
    }));
    expect(doc).toMatchObject({ externalId: id, externalContractId: contractId, number: '000123', issuedAt: '2026-10-08',
      amount: '1234.50', state: 'posted', paidAmount: null, currency: null, dueAt: null });
    expect(doc.payload).not.toHaveProperty('ДатаОплаты');
  });

  it('does not infer a relation from a title or contract number', () => {
    expect(normalizeOnecDocument('invoice', row({ Description: 'Оплата по договору №12', НомерДоговора: '12' })).externalContractId).toBeNull();
    expect(normalizeOnecDocument('contract', row({ Description: 'Договор №12', Дата: '0001-01-01T00:00:00' })).issuedAt).toBeNull();
  });

  it('fails ambiguous references and malformed financial facts rather than choosing a value', () => {
    for (const input of [
      { ДоговорКонтрагента_Key: contractId, Договор_Key: id },
      { СуммаДокумента: 'NaN' }, { СуммаДокумента: -1 }, { СуммаДокумента: '12.999' },
      { Date: '2026-02-31T00:00:00' }, { Договор_Key: 'not-a-guid' },
    ]) expect(() => normalizeOnecDocument('invoice', row(input))).toThrow();
  });
});

describe('1C idempotent persistence', () => {
  it('upserts within an explicit account/source and derives invoice links only from the exact contract reference', async () => {
    const query = vi.fn(async () => ({ rows: [{ linked: '1', unmapped: '1' }], rowCount: 1 }));
    const db = { query } as unknown as Db;
    const docs = [normalizeOnecDocument('contract', row({ Ref_Key: contractId })), normalizeOnecDocument('invoice', row({ Договор_Key: contractId }))];
    const result = await saveOnecSnapshot(db, 1, sourceKey, docs, '2026-10-08T00:00:00Z');
    expect(result).toMatchObject({ contracts: 1, invoices: 1, linked: 1, unmapped: 1 });
    const calls = query.mock.calls as unknown as Array<[string, unknown[]]>;
    expect(calls[0]![0]).toContain('pg_advisory_xact_lock');
    expect(calls[1]![0]).toContain('ON CONFLICT (account_id,provider,source_key,kind,external_id)');
    expect(calls[1]![0].split('DO UPDATE SET')[1]).not.toContain('record_id=');
    expect(calls[3]![0]).toContain('c.external_id=i.external_contract_id');
    expect(calls[3]![0]).toContain('r.account_id=c.account_id');
    expect(calls.every(([, args]) => args[0] === 1 && args[1] === sourceKey)).toBe(true);
    expect(JSON.parse(calls[1]![1][2] as string)[1].paidAmount).toBeNull();
  });

  it('rejects duplicate source identities before any write', async () => {
    const query = vi.fn();
    const doc = normalizeOnecDocument('invoice', row());
    await expect(saveOnecSnapshot({ query } as unknown as Db, 1, sourceKey, [doc, doc], '2026-10-08T00:00:00Z')).rejects.toThrow('Duplicate');
    expect(query).not.toHaveBeenCalled();
  });
});
