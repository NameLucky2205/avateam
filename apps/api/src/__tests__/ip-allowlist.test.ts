// Список разрешённых адресов: IPv4 и IPv6 подсети должны работать, иначе аккаунт запирается (#506).
import { describe, test, expect } from 'vitest';
import { ipMatchesCidrForTests as matches, isValidCidr } from '../security/login-guard.js';

describe('ipMatchesCidr', () => {
  test('точное совпадение адреса', () => {
    expect(matches('10.0.0.7', '10.0.0.7')).toBe(true);
    expect(matches('10.0.0.8', '10.0.0.7')).toBe(false);
  });

  test('одиночный хост через /32', () => {
    expect(matches('10.0.0.7', '10.0.0.7/32')).toBe(true);
    expect(matches('10.0.0.8', '10.0.0.7/32')).toBe(false);
  });

  test('подсеть /24 — то, ради чего правка', () => {
    expect(matches('192.168.1.15', '192.168.1.0/24')).toBe(true);
    expect(matches('192.168.1.255', '192.168.1.0/24')).toBe(true);
    expect(matches('192.168.2.1', '192.168.1.0/24')).toBe(false);
  });

  test('нестандартные маски считаются по битам', () => {
    expect(matches('10.1.3.4', '10.1.0.0/16')).toBe(true);
    expect(matches('10.2.3.4', '10.1.0.0/16')).toBe(false);
    expect(matches('10.0.0.130', '10.0.0.128/25')).toBe(true);
    expect(matches('10.0.0.127', '10.0.0.128/25')).toBe(false);
  });

  test('адрес сети задан не по границе — маска всё равно применяется', () => {
    expect(matches('192.168.1.15', '192.168.1.7/24')).toBe(true);
  });

  test('/0 разрешает всё — это осознанный выбор администратора', () => {
    expect(matches('8.8.8.8', '0.0.0.0/0')).toBe(true);
  });

  test('IPv4-mapped IPv6 — тот же адрес', () => {
    expect(matches('::ffff:192.168.1.15', '192.168.1.0/24')).toBe(true);
    expect(matches('::ffff:10.0.0.7', '10.0.0.7')).toBe(true);
  });

  test('мусор не совпадает молча', () => {
    expect(matches('10.0.0.7', '')).toBe(false);
    expect(matches('10.0.0.7', 'не адрес')).toBe(false);
    expect(matches('10.0.0.7', '10.0.0.7/99')).toBe(false);
    expect(matches('10.0.0.300', '10.0.0.0/24')).toBe(false);
  });

  test('IPv6 — точное совпадение (включая разный формат/регистр) и подсети /0..128 (#506)', () => {
    expect(matches('2001:db8::1', '2001:db8::1')).toBe(true);
    expect(matches('2001:0db8:0000:0000::0001', '2001:db8::1')).toBe(true);
    expect(matches('2001:DB8::1', '2001:db8::1/128')).toBe(true);
    expect(matches('2001:db8::2', '2001:db8::/32')).toBe(true);
    expect(matches('2001:db8:ffff::1', '2001:db8::/32')).toBe(true);
    expect(matches('2001:db9::1', '2001:db8::/32')).toBe(false);
    expect(matches('2001:db8:abcd:0012::ff', '2001:db8:abcd:12::/64')).toBe(true);
    expect(matches('2001:db8:abcd:0013::ff', '2001:db8:abcd:12::/64')).toBe(false);
    expect(matches('fe80::1', '::/0')).toBe(true);
  });

  test('нет кросс-семейных совпадений между IPv4 и IPv6', () => {
    expect(matches('192.168.1.15', '::/0')).toBe(false);
    expect(matches('192.168.1.15', '2001:db8::/32')).toBe(false);
    expect(matches('2001:db8::1', '0.0.0.0/0')).toBe(false);
    expect(matches('192.168.1.15', '::ffff:192.168.1.0/120')).toBe(true);
    expect(matches('::FFFF:192.168.1.15', '192.168.1.0/24')).toBe(true);
    expect(matches('0:0:0:0:0:ffff:192.168.1.15', '192.168.1.0/24')).toBe(true);
    expect(matches('::ffff:c0a8:010f', '192.168.1.0/24')).toBe(true);
  });

  test('паритет isValidCidr и ipMatchesCidr', () => {
    for (const valid of ['10.0.0.7', '192.168.1.0/24', '0.0.0.0/0', '2001:db8::1', '2001:db8::/32', '2001:db8::1/128', '::/0']) {
      expect(isValidCidr(valid), valid).toBe(true);
    }
    for (const invalid of ['', 'не адрес', '10.0.0.7/33', '2001:db8::/129', '2001:db8:: /32', '010.0.0.1', '2001:db8::/064', '10.0.0.0/00']) {
      expect(isValidCidr(invalid), invalid).toBe(false);
      expect(matches('10.0.0.1', invalid), invalid).toBe(false);
      expect(matches('2001:db8::1', invalid), invalid).toBe(false);
    }
  });
});
