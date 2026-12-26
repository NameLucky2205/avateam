import { expect, it } from 'vitest';
import { encodeBase32, matchingTotpStep, newRecoveryCodes, newTotpSecret, recoveryHash, totpAtStep } from './totp.js';

// Внешние эталонные значения RFC 6238 Appendix B, SHA-1, 8 цифр.
it.each([[59, '94287082'], [1111111109, '07081804'], [1111111111, '14050471'], [1234567890, '89005924'], [2000000000, '69279037'], [20000000000, '65353130']])('TOTP RFC 6238 t=%s', (seconds, expected) => {
  const secret = encodeBase32(Buffer.from('12345678901234567890'));
  expect(totpAtStep(secret, Math.floor(Number(seconds) / 30), 8)).toBe(expected);
});

it('принимает только соседние шаги и запрещает повтор/старый шаг', () => {
  const secret = newTotpSecret(), step = 100000;
  expect(matchingTotpStep(secret, totpAtStep(secret, step), -1, step * 30000)).toBe(step);
  expect(matchingTotpStep(secret, totpAtStep(secret, step), step, step * 30000)).toBeNull();
  expect(matchingTotpStep(secret, totpAtStep(secret, step - 1), -1, step * 30000)).toBe(step - 1);
  expect(matchingTotpStep(secret, totpAtStep(secret, step - 2), -1, step * 30000)).toBeNull();
  expect(matchingTotpStep(secret, '12345', -1, step * 30000)).toBeNull();
});

it('резервные коды имеют 128 бит и нормализуют только разделители/регистр', () => {
  const codes = newRecoveryCodes();
  expect(new Set(codes).size).toBe(10);
  for (const code of codes) {
    expect(code).toMatch(/^[a-f0-9]{8}(-[a-f0-9]{8}){3}$/);
    expect(recoveryHash(code)).toBe(recoveryHash(code.toUpperCase().replaceAll('-', ' ')));
  }
  expect(newTotpSecret()).toMatch(/^[A-Z2-7]{32}$/);
});
