import type { LookupAddress } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isPublicAddress, parsePublicHttpUrl, safeOutboundFetch } from '../security/outbound-http.js';

const lookup = vi.hoisted(() => vi.fn<() => Promise<LookupAddress[]>>());
vi.mock('node:dns/promises', () => ({ lookup }));

describe('исходящие HTTP-запросы', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it.each([
    { address: '8.8.8.8', family: 4 },
    { address: '2606:4700:4700::1111', family: 6 },
  ])('фиксирует семейство IPv$family и выбранный адрес без повторного DNS в Node 24', async (chosen) => {
    lookup.mockResolvedValue([chosen, { address: '1.1.1.1', family: 4 }]);
    const request = vi.spyOn(https, 'request').mockImplementation(() => {
      throw new Error('test: no network');
    });
    await expect(safeOutboundFetch('https://example.org/hook', {})).rejects.toThrow('test: no network');
    const options = request.mock.calls[0]![1] as https.RequestOptions;
    expect(options.family).toBe(chosen.family);
    const callback = vi.fn();
    options.lookup!('example.org', { family: options.family }, callback);
    expect(callback).toHaveBeenCalledWith(null, chosen.address, chosen.family);
    expect(lookup).toHaveBeenCalledOnce();
  });

  it('отклоняет loopback, частные, link-local и IPv4-mapped адреса', () => {
    for (const address of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '192.168.1.1', '::1', '::ffff:127.0.0.1']) {
      expect(isPublicAddress(address)).toBe(false);
    }
    expect(isPublicAddress('8.8.8.8')).toBe(true);
  });

  it('не принимает прямой локальный URL и встроенные учётные данные', async () => {
    expect(() => parsePublicHttpUrl('http://127.0.0.1:4000/')).toThrow();
    expect(() => parsePublicHttpUrl('https://user:pass@example.com/')).toThrow();
    const request = vi.spyOn(http, 'request').mockImplementation(() => {
      throw new Error('test: no network');
    });
    lookup.mockResolvedValue([{ address: '127.0.0.1', family: 4 }]);
    await expect(safeOutboundFetch('http://localhost:9/', {})).rejects.toThrow('не является публичным');
    expect(request).not.toHaveBeenCalled();
  });
});
