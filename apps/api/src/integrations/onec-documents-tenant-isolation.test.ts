import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';

vi.mock('../metamodel.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../metamodel.js')>();
  return { ...original, accountTimezone: async () => 'UTC' };
});

import {
  accountingReaderFor,
  ONEC_NOT_CONFIGURED_MESSAGE,
  onecReaderFor,
} from './onec-documents.js';
import { financeRouter } from '../finance/routes.js';

const GLOBAL_UNF = 'https://1cfresh.com/a/sbm/101/odata/standard.odata/';
const GLOBAL_BP = 'https://1cfresh.com/a/ea/101/odata/standard.odata/';
const TENANT2_UNF = 'https://1cfresh.com/a/sbm/202/odata/standard.odata/';
const TENANT3_UNF = 'https://1cfresh.com/a/sbm/303/odata/standard.odata/';
const TENANT3_BP = 'https://1cfresh.com/a/ea/303/odata/standard.odata/';

describe('#481: изоляция ONEC_ACCOUNTING_BASE_URL между тенантами', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('тенант из ONEC_TENANTS_JSON (массив) без accountingBaseUrl не наследует глобальный ONEC_ACCOUNTING_BASE_URL', () => {
    const env = {
      ONEC_ACCOUNT_ID: '10',
      ONEC_BASE_URL: GLOBAL_UNF,
      ONEC_ACCOUNTING_BASE_URL: GLOBAL_BP,
      ONEC_USERNAME: 'svc_a',
      ONEC_PASSWORD: 'secret_a',
      ONEC_TENANTS_JSON: JSON.stringify([
        { accountId: 20, baseUrl: TENANT2_UNF, username: 'svc_b', password: 'secret_b' },
        {
          accountId: 30,
          baseUrl: TENANT3_UNF,
          accountingBaseUrl: TENANT3_BP,
          username: 'svc_c',
          password: 'secret_c',
        },
      ]),
    };

    expect(accountingReaderFor(10, env).source).toBe(GLOBAL_BP);
    expect(onecReaderFor(20, env).source).toBe(TENANT2_UNF);
    expect(() => accountingReaderFor(20, env)).toThrow(ONEC_NOT_CONFIGURED_MESSAGE);
    expect(accountingReaderFor(30, env).source).toBe(TENANT3_BP);
  });

  it('тенант из ONEC_TENANTS_JSON (объект) с пустым или пробельным accountingBaseUrl не наследует глобальный адрес БП', () => {
    const env = {
      ONEC_ACCOUNT_ID: '10',
      ONEC_BASE_URL: GLOBAL_UNF,
      ONEC_ACCOUNTING_BASE_URL: GLOBAL_BP,
      ONEC_USERNAME: 'svc_a',
      ONEC_PASSWORD: 'secret_a',
      ONEC_TENANTS_JSON: JSON.stringify({
        '20': { baseUrl: TENANT2_UNF, accountingBaseUrl: '   ', username: 'svc_b', password: 'secret_b' },
        '10': { baseUrl: GLOBAL_UNF, username: 'svc_a_tenant', password: 'secret_a_tenant' },
      }),
    };

    expect(() => accountingReaderFor(20, env)).toThrow(ONEC_NOT_CONFIGURED_MESSAGE);
    expect(() => accountingReaderFor(10, env)).toThrow(ONEC_NOT_CONFIGURED_MESSAGE);
  });

  describe('HTTP-маршруты финансов в режиме FINANCE_ACCESS_MODE=owners', () => {
    const app = express();
    app.use((req, _res, next) => {
      req.auth = {
        userId: Number(req.headers['x-test-user'] ?? 2),
        accountId: Number(req.headers['x-test-account'] ?? 20),
        role: 'owner',
        login: 'tenant2-owner',
        isStaff: true,
      } as never;
      next();
    });
    app.use('/api', financeRouter);

    let server: Server;
    let base = '';

    beforeAll(async () => {
      await new Promise<void>((resolve) => {
        server = app.listen(0, () => {
          const addr = server.address();
          base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
          resolve();
        });
      });
    });

    afterAll(async () => {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    });

    it('возвращает configured: false и не отправляет запросы в чужую 1С:Бухгалтерию', async () => {
      vi.stubEnv('FINANCE_ACCESS_MODE', 'owners');
      vi.stubEnv('ONEC_ACCOUNT_ID', '10');
      vi.stubEnv('ONEC_BASE_URL', GLOBAL_UNF);
      vi.stubEnv('ONEC_ACCOUNTING_BASE_URL', GLOBAL_BP);
      vi.stubEnv('ONEC_USERNAME', 'svc_a');
      vi.stubEnv('ONEC_PASSWORD', 'secret_a');
      vi.stubEnv(
        'ONEC_TENANTS_JSON',
        JSON.stringify([{ accountId: 20, baseUrl: TENANT2_UNF, username: 'svc_b', password: 'secret_b' }]),
      );

      const realFetch = globalThis.fetch;
      const onecSpy = vi.fn();
      vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.includes('1cfresh.com')) {
          onecSpy(url);
          return Promise.reject(new Error('Must not call external 1C accounting URL'));
        }
        return realFetch(input, init);
      });

      for (const path of [
        '/api/finance/accounting-bank?month=2025-10',
        '/api/finance/payroll?month=2025-10',
        '/api/finance/control?month=2025-10',
      ]) {
        const res = await realFetch(`${base}${path}`, { headers: { 'x-test-account': '20' } });
        expect(res.status, path).toBe(200);
        const body = await res.json();
        expect(body, path).toMatchObject({ configured: false });
      }
      expect(onecSpy).not.toHaveBeenCalled();
    });
  });
});
