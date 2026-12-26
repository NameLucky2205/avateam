// Хеширование паролей для db-скриптов. Формат строго совпадает с
// apps/api/src/auth/password.ts: `scrypt$N$r$p$saltHex$hashHex`.
import { randomBytes, scrypt as scryptCb } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb);
const N = 16384, R = 8, P = 1, KEYLEN = 32, SALT_BYTES = 16;

export async function hashPassword(plain) {
  const salt = randomBytes(SALT_BYTES);
  const derived = await scrypt(plain, salt, KEYLEN, { N, r: R, p: P });
  return `scrypt$${N}$${R}$${P}$${salt.toString('hex')}$${derived.toString('hex')}`;
}
