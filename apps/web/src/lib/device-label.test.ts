import { describe, expect, it } from 'vitest';
import { deviceLabel, ipLabel } from './device-label';

describe('deviceLabel', () => {
  it('браузер и система', () => {
    expect(deviceLabel('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'))
      .toBe('Chrome · macOS');
    expect(deviceLabel('Mozilla/5.0 (Windows NT 10.0) Chrome/120 YaBrowser/24.1 Safari/537.36')).toBe('Яндекс Браузер · Windows');
    // iPhone пишет «like Mac OS X» — это iOS, а не macOS.
    expect(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1'))
      .toBe('Safari · iOS');
  });
  it('скрипты и пустота', () => {
    expect(deviceLabel('curl/8.4.0')).toBe('curl (скрипт)');
    expect(deviceLabel(null)).toBe('');
    expect(deviceLabel('x'.repeat(50))).toHaveLength(43);
  });
});

describe('ipLabel', () => {
  it('локальный адрес называем словами', () => {
    expect(ipLabel('127.0.0.1')).toBe('локально');
    expect(ipLabel('203.0.113.5')).toBe('203.0.113.5');
    expect(ipLabel(null)).toBe('');
  });
});
