// Список разрешённых адресов: подсеть должна работать, иначе аккаунт запирается.
import { describe, test, expect } from 'vitest';
import { ipMatchesCidrForTests as matches } from '../security/login-guard.js';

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

  test('IPv6 — только точное совпадение, без выдуманных подсетей', () => {
    expect(matches('2001:db8::1', '2001:db8::1')).toBe(true);
    expect(matches('2001:db8::2', '2001:db8::/32')).toBe(false);
  });
});
