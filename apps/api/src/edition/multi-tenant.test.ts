import { afterEach, describe, expect, it, vi } from 'vitest';
import { canSeeFinance, financeAccessMode } from '../finance/config.js';
import { getOnecConnectionStatus, onecReaderFor } from '../integrations/onec-documents.js';
import { rostelecomConfig, rostelecomTenantsConfig } from '../channels/rostelecom.js';

describe('multi-tenant configuration support (Phase 3)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe('finance/config multi-tenant owners mode', () => {
    it('preserves strict single_owner mode by default', () => {
      vi.stubEnv('FINANCE_ACCESS_MODE', '');
      vi.stubEnv('FINANCE_OWNER_ACCOUNT_ID', '1');
      vi.stubEnv('FINANCE_OWNER_USER_ID', '1');
      expect(financeAccessMode()).toBe('single_owner');
      expect(canSeeFinance({ accountId: 1, userId: 1, role: 'owner', login: 'admin', isStaff: true })).toBe(true);
      expect(canSeeFinance({ accountId: 2, userId: 5, role: 'owner', login: 'ceo', isStaff: true })).toBe(false);
    });

    it('allows any account staff owner and listed finance admins in owners mode', () => {
      vi.stubEnv('FINANCE_ACCESS_MODE', 'owners');
      vi.stubEnv('FINANCE_ALLOWED_LOGINS', 'cfo, fin_dir');
      expect(financeAccessMode()).toBe('owners');
      expect(canSeeFinance({ accountId: 42, userId: 7, role: 'owner', login: 'ceo', isStaff: true })).toBe(true);
      expect(canSeeFinance({ accountId: 42, userId: 8, role: 'admin', login: 'cfo', isStaff: true })).toBe(true);
      expect(canSeeFinance({ accountId: 42, userId: 9, role: 'admin', login: 'other_admin', isStaff: true })).toBe(false);
      expect(canSeeFinance({ accountId: 42, userId: 10, role: 'owner', login: 'client_owner', isStaff: false })).toBe(false);
    });
  });

  describe('integrations/onec-documents multi-tenant ONEC_TENANTS_JSON', () => {
    it('resolves separate 1C OData credentials per accountId without leaking across tenants', () => {
      const env = {
        ONEC_TENANTS_JSON: JSON.stringify([
          {
            accountId: 10,
            baseUrl: 'https://1cfresh.com/a/sbm/101/odata/standard.odata',
            username: 'svc_a',
            password: 'secret_a',
          },
          {
            accountId: 20,
            baseUrl: 'https://1cfresh.com/a/sbm/202/odata/standard.odata',
            username: 'svc_b',
            password: 'secret_b',
          },
        ]),
      };
      const status10 = getOnecConnectionStatus(10, env);
      const status20 = getOnecConnectionStatus(20, env);
      const status30 = getOnecConnectionStatus(30, env);

      expect(status10.configured).toBe(true);
      expect(status20.configured).toBe(true);
      expect(status10.sourceKey).not.toBe(status20.sourceKey);
      expect(status30.configured).toBe(false);
      expect(onecReaderFor(10, env).source).toContain('/a/sbm/101/');
      expect(onecReaderFor(20, env).source).toContain('/a/sbm/202/');
      expect(() => onecReaderFor(30, env)).toThrow();
    });
  });

  describe('channels/rostelecom multi-tenant ROSTELECOM_TENANTS_JSON', () => {
    it('resolves tenant config and accountId by X-Client-ID', () => {
      const env: NodeJS.ProcessEnv = {
        ROSTELECOM_TENANTS_JSON: JSON.stringify([
          { accountId: 11, clientId: 'cid-a', signingKey: 'key-a', domain: 'a.pbx.example.com' },
          { accountId: 22, clientId: 'cid-b', signingKey: 'key-b', domain: 'b.pbx.example.com' },
        ]),
      };
      expect(rostelecomTenantsConfig(env)).toHaveLength(2);
      expect(rostelecomConfig('cid-b', env)).toEqual({
        accountId: 22,
        clientId: 'cid-b',
        signingKey: 'key-b',
        domain: 'b.pbx.example.com',
      });
    });
  });
});
