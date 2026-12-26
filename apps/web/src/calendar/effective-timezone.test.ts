import { describe, expect, it } from 'vitest';
import { effectiveTimeZone, organizationZoneLabel, unsetPersonalZone } from './effective-timezone';

describe('пояс календаря (жучок №106)', () => {
  it('личный пояс главнее всего', () => {
    expect(effectiveTimeZone({ timeZone: 'Asia/Yakutsk', personalTimeZone: 'Asia/Yakutsk', organizationTimeZone: 'Etc/UTC' }, 'Europe/Moscow'))
      .toBe('Asia/Yakutsk');
  });
  it('организация на умолчании UTC, личного нет — пояс браузера', () => {
    expect(effectiveTimeZone({ timeZone: 'Etc/UTC', personalTimeZone: null, organizationTimeZone: 'Etc/UTC' }, 'Asia/Yakutsk'))
      .toBe('Asia/Yakutsk');
  });
  it('настроенный пояс организации не подменяется браузером', () => {
    expect(effectiveTimeZone({ timeZone: 'Asia/Yakutsk', personalTimeZone: null, organizationTimeZone: 'Asia/Yakutsk' }, 'Europe/Moscow'))
      .toBe('Asia/Yakutsk');
  });
  it('браузер не сообщил пояс — остаётся пояс организации', () => {
    expect(effectiveTimeZone({ timeZone: 'Etc/UTC', personalTimeZone: null, organizationTimeZone: 'Etc/UTC' }, undefined)).toBe('Etc/UTC');
  });
});

describe('настройка «Как в организации» говорит, какой пояс на деле (GitLab #110)', () => {
  it('организация на UTC — подпись называет пояс браузера, а не Etc/UTC', () => {
    expect(organizationZoneLabel('Etc/UTC', 'Asia/Yakutsk')).toBe('Как в организации — пояс не задан, по браузеру: Asia/Yakutsk');
  });
  it('настроенная организация — её пояс', () => {
    expect(organizationZoneLabel('Asia/Yakutsk', 'Europe/Moscow')).toBe('Как в организации — Asia/Yakutsk');
    expect(organizationZoneLabel('Etc/UTC', undefined)).toBe('Как в организации — Etc/UTC');
  });
  it('пояс без личного — как у календаря, даже когда личный сейчас выбран', () => {
    const prefs = { timeZone: 'Europe/Moscow', personalTimeZone: 'Europe/Moscow', organizationTimeZone: 'Etc/UTC' };
    expect(unsetPersonalZone(prefs, 'Asia/Yakutsk')).toBe('Asia/Yakutsk');
    expect(unsetPersonalZone({ ...prefs, organizationTimeZone: 'Asia/Vladivostok' }, 'Asia/Yakutsk')).toBe('Asia/Vladivostok');
  });
});
