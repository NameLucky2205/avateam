import { describe, expect, it } from 'vitest';
import { diagnosticLocation, diagnosticNetworkArea, safeDiagnosticText, sanitizeBugDiagnostics } from './bug-diagnostics.js';

describe('Диагностика репорта', () => {
  it.each(['Authorization: Basic private', '{"password":"two words"}', 'Bearer abc',
    'refreshToken = secret', 'access%255Ftoken%253D123', 'Cookie: sid=123', 'X-Api-Key: sec',
    'https://user:pw@example.org', 'https://example.org/cb?code=private', 'пароль от сайта', 'GET /api/search?q=личное', '/app#view=mail', 'GET ../report%3Fid%3D7',
    'bugcap_abcdef1234567890', 'bugstand_abcdef1234567890'])(
    'скрывает значение целиком (%s)', value => expect(safeDiagnosticText(value)).toBe('[скрыто]'),
  );
  it('оставляет только источник и известный раздел URL', () => {
    expect(diagnosticLocation('https://me:pwd@example.org/dev/123?q=test#mail')).toBe('https://example.org/dev');
    expect(diagnosticLocation('https://staging.example.com/labs/42?token=secret')).toBe('https://staging.example.com/labs');
    expect(diagnosticLocation('https://example.org/anything/secret')).toBe('https://example.org/');
    expect(diagnosticLocation('data:text/plain,foo')).toBe('[скрыто]');
    expect(diagnosticNetworkArea('/api/v1/labs/77')).toBe('labs');
    expect(diagnosticNetworkArea('/api/records/12')).toBe('records');
    expect(diagnosticNetworkArea('/api/health')).toBe('health');
    const request = { area: 'health', method: 'GET', status: 200, duration: 7 };
    expect(sanitizeBugDiagnostics({ network: [{ ...request, url: '/api/health?secret=x' }] }).network).toEqual([request]);
  });
  it('проверяет на сервере и произвольный JSON старых клиентов', () => {
    const safe = sanitizeBugDiagnostics({
      arbitrary: 'bad', cookie: 'bad', source: 'external', recordingDurationSec: 42.4, consoleTail: [
        null, { kind: 'console.warn', time: 'now', text: 'Не загружено', more: 'bad' },
        { kind: 'console.log', time: 'now', text: 'Открыт экран стенда' },
        { kind: 'console.error', time: 'now', text: 'password=bad' },
      ], network: [{ area: 'records', duration: 12.3, status: 404, headers: 'bad' },
        { area: 'bad', duration: 9, status: 200, method: 'post' }, { area: 'dev', duration: -1, status: 200 }],
    });
    expect(JSON.stringify(safe)).not.toContain('bad');
    expect(safe.source).toBe('external');
    expect(safe.recordingDurationSec).toBe(42);
    expect(safe.network).toEqual([
      { area: 'records', duration: 12, status: 404 },
      { area: 'other', duration: 9, status: 200, method: 'POST' },
    ]);
    expect(safe.consoleTail).toEqual([
      { kind: 'console.warn', time: 'now', text: 'Не загружено' },
      { kind: 'console.log', time: 'now', text: 'Открыт экран стенда' },
      { kind: 'console.error', time: 'now', text: '[скрыто]' },
    ]);
  });
});
