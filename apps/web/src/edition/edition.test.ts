// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import {
  CE_LIMITS,
  capabilitiesForPlan,
  type EditionContext,
} from '@avateam/shared';
import CapabilityGate from './CapabilityGate.vue';
import EditionBanner from './EditionBanner.vue';
import UpgradeNotice from './UpgradeNotice.vue';
import EditionPanel from '../settings/panels/EditionPanel.vue';
import { HttpError, isEditionRequiredError } from '../http';
import { communityComponentRegistry } from './community-registry';
import {
  canMutateCapability,
  editionContext,
  hasCapability,
  isCapabilityReadOnly,
  isEnterprise,
  resetEditionContext,
  setEditionContext,
} from './index';

let app: App | null = null;
let host: HTMLDivElement | null = null;

function mountGate(props: { capability: 'crm.dadata' | 'finance.onec'; requireMutation?: boolean }, withFallback = true) {
  host = document.createElement('div');
  document.body.appendChild(host);
  app = createApp({
    render: () => h(
      CapabilityGate,
      props,
      withFallback
        ? {
            default: () => h('span', { 'data-slot': 'default' }, 'Платный модуль'),
            fallback: () => h('span', { 'data-slot': 'fallback' }, 'Доступно в Pro/Enterprise'),
          }
        : {
            default: () => h('span', { 'data-slot': 'default' }, 'Платный модуль'),
          },
    ),
  });
  app.mount(host);
  return host;
}

function makeEnterpriseContext(overrides: Partial<EditionContext> = {}): EditionContext {
  return {
    edition: 'enterprise',
    plan: 'enterprise',
    status: 'active',
    capabilities: capabilitiesForPlan('enterprise'),
    readOnlyCapabilities: [],
    seatsLimit: 100,
    expiresAt: '2027-01-01T00:00:00.000Z',
    graceEndsAt: '2027-01-31T00:00:00.000Z',
    customer: 'ООО Пример',
    limits: null,
    ...overrides,
  };
}

afterEach(() => {
  if (app) {
    app.unmount();
    app = null;
  }
  if (host) {
    host.remove();
    host = null;
  }
  resetEditionContext();
});

describe('web edition store & CapabilityGate', () => {
  it('defaults to Community Edition with empty component registry', () => {
    expect(editionContext.value).toEqual({
      edition: 'community',
      plan: 'community',
      status: 'unlicensed',
      capabilities: [],
      readOnlyCapabilities: [],
      seatsLimit: null,
      expiresAt: null,
      graceEndsAt: null,
      customer: null,
      limits: CE_LIMITS,
    });
    expect(isEnterprise()).toBe(false);
    expect(hasCapability('crm.dadata')).toBe(false);
    expect(canMutateCapability('crm.dadata')).toBe(false);
    expect(isCapabilityReadOnly('crm.dadata')).toBe(false);
    expect(communityComponentRegistry).toEqual({});
    expect(Object.isFrozen(communityComponentRegistry)).toBe(true);
  });

  it('hydrates Enterprise context immutably and reflects plan capabilities', () => {
    const mutableCaps = [...capabilitiesForPlan('pro')];
    setEditionContext(makeEnterpriseContext({ plan: 'pro', capabilities: mutableCaps }));
    mutableCaps.push('finance.onec');

    expect(isEnterprise()).toBe(true);
    expect(editionContext.value.plan).toBe('pro');
    expect(hasCapability('crm.dadata')).toBe(true);
    expect(canMutateCapability('crm.dadata')).toBe(true);
    expect(hasCapability('finance.onec')).toBe(false);
  });

  it('renders fallback in CE and reactively switches to default slot after Enterprise hydration', async () => {
    const el = mountGate({ capability: 'crm.dadata' });
    expect(el.querySelector('[data-slot="default"]')).toBeNull();
    expect(el.querySelector('[data-slot="fallback"]')?.textContent).toBe('Доступно в Pro/Enterprise');

    setEditionContext(makeEnterpriseContext({ plan: 'pro', capabilities: capabilitiesForPlan('pro') }));
    await nextTick();

    expect(el.querySelector('[data-slot="default"]')?.textContent).toBe('Платный модуль');
    expect(el.querySelector('[data-slot="fallback"]')).toBeNull();
  });

  it('renders nothing in CE when fallback slot is omitted', () => {
    const el = mountGate({ capability: 'finance.onec' }, false);
    expect(el.textContent).toBe('');
  });

  it('preserves read-only access on expired licenses while gating mutations when requireMutation=true', async () => {
    setEditionContext(
      makeEnterpriseContext({
        status: 'expired',
        capabilities: [],
        readOnlyCapabilities: capabilitiesForPlan('enterprise'),
      }),
    );

    expect(hasCapability('finance.onec')).toBe(true);
    expect(canMutateCapability('finance.onec')).toBe(false);
    expect(isCapabilityReadOnly('finance.onec')).toBe(true);

    const readEl = mountGate({ capability: 'finance.onec', requireMutation: false });
    expect(readEl.querySelector('[data-slot="default"]')?.textContent).toBe('Платный модуль');
    expect(readEl.querySelector('[data-slot="fallback"]')).toBeNull();

    app!.unmount();
    host!.remove();

    const writeEl = mountGate({ capability: 'finance.onec', requireMutation: true });
    expect(writeEl.querySelector('[data-slot="default"]')).toBeNull();
    expect(writeEl.querySelector('[data-slot="fallback"]')?.textContent).toBe('Доступно в Pro/Enterprise');
  });

  it('UpgradeNotice renders Pro vs Enterprise badges and read-only mode copy', () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp({ render: () => h(UpgradeNotice, { capability: 'crm.dadata' }) });
    app.mount(host);
    expect(host.textContent).toContain('AVATEAM Pro');
    expect(host.textContent).toContain('DaData');
    app.unmount();
    host.remove();

    setEditionContext(makeEnterpriseContext({ status: 'expired', capabilities: [], readOnlyCapabilities: ['finance.onec'] }));
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp({ render: () => h(UpgradeNotice, { capability: 'finance.onec' }) });
    app.mount(host);
    expect(host.textContent).toContain('Только чтение');
    expect(host.textContent).toContain('Продлить лицензию');
  });

  it('EditionBanner stays hidden in CE and active Enterprise, and warns during grace/expired states', async () => {
    let opened = 0;
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp({ render: () => h(EditionBanner, { onOpenLicense: () => { opened += 1; } }) });
    app.mount(host);
    expect(host.querySelector('[data-testid="edition-license-banner"]')).toBeNull();

    setEditionContext(makeEnterpriseContext({ status: 'active' }));
    await nextTick();
    expect(host.querySelector('[data-testid="edition-license-banner"]')).toBeNull();

    setEditionContext(makeEnterpriseContext({ status: 'grace', graceEndsAt: '2027-01-31T00:00:00.000Z' }));
    await nextTick();
    const banner = host.querySelector('[data-testid="edition-license-banner"]');
    expect(banner).not.toBeNull();
    expect(banner?.textContent).toContain('Льготный период'.toLowerCase().slice(1));
    banner?.querySelector('button')?.click();
    expect(opened).toBe(1);

    setEditionContext(makeEnterpriseContext({ status: 'expired', capabilities: [], readOnlyCapabilities: capabilitiesForPlan('enterprise') }));
    await nextTick();
    expect(host.textContent).toContain('только для чтения');
  });

  it('EditionPanel renders Community Edition limits cleanly without EE imports', () => {
    host = document.createElement('div');
    document.body.appendChild(host);
    app = createApp({ render: () => h(EditionPanel) });
    app.mount(host);
    expect(host.textContent).toContain('Community Edition');
    expect(host.textContent).toContain(`до ${CE_LIMITS.maxBasicWorkflows}`);
    expect(host.textContent).toContain(`до ${CE_LIMITS.maxRagAgents}`);
    expect(host.textContent).toContain(`${CE_LIMITS.maxTelegramBots} Telegram`);
  });

  it('isEditionRequiredError identifies HTTP 402 EDITION_CAPABILITY_REQUIRED errors', () => {
    const err = new HttpError('Upgrade required', {
      status: 402,
      code: 'EDITION_CAPABILITY_REQUIRED',
      capability: 'finance.onec',
      upgradeUrl: 'https://avateam.ru/pricing',
    });
    expect(isEditionRequiredError(err)).toBe(true);
    expect(err.capability).toBe('finance.onec');
    expect(err.upgradeUrl).toBe('https://avateam.ru/pricing');
    expect(isEditionRequiredError(new HttpError('Forbidden', { status: 403 }))).toBe(false);
  });
});
