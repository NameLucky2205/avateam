import { randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import { t } from '@avateam/shared';

// scrypt — устойчивый к перебору KDF из стандартной библиотеки Node (без внешних
// зависимостей). Формат хранения: `scrypt$N$r$p$saltHex$hashHex`. Параметры зашиты
// в строку, поэтому проверка устойчива к изменению дефолтов: verifyPassword берёт
// N/r/p ИЗ САМОГО ХЕША, а не из констант ниже. Поэтому поднятие N для новых хешей
// обратно-совместимо — старые хеши продолжают верифицироваться со своим (меньшим) N,
// а needsRehash помечает их для прозрачного ре-хеша при следующем входе.

const N = 65536; // целевой cost для НОВЫХ хешей (2^16, поднят с 2^14 по итогам аудита)
const R = 8;
const P = 1;
const KEYLEN = 32;
const SALT_BYTES = 16;
/** Максимальная длина пароля до scrypt — защита от CPU/память DoS на сверхдлинных строках. */
export const MAX_PASSWORD_LENGTH = 256;
// scrypt требует ≈128*N*r байт памяти: при N=2^16, r=8 это ≈64 МиБ — больше дефолтного
// maxmem Node (32 МиБ), из-за чего scrypt бросил бы «memory limit exceeded». Поднимаем
// лимит с запасом. Передаём maxmem и в verify: старые хеши с меньшим N так тоже проходят.
const MAXMEM = 128 * 1024 * 1024;

// Типобезопасная обёртка: promisify(scrypt) теряет перегрузку с options, поэтому
// оборачиваем вручную и явно принимаем ScryptOptions.
function scrypt(password: string, salt: Buffer, keylen: number, options: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCb(password, salt, keylen, options, (err, derivedKey) =>
      err ? reject(err) : resolve(derivedKey)
    );
  });
}

export const DUMMY_PASSWORD_HASH = `scrypt$${N}$${R}$${P}$${'00'.repeat(SALT_BYTES)}$${'00'.repeat(KEYLEN)}`;

/** Захешировать пароль. Возвращает самодостаточную строку для password_hash. */
export async function hashPassword(plain: string): Promise<string> {
  if (plain.length > MAX_PASSWORD_LENGTH) {
    throw Object.assign(
      new Error(t('{v0}: не длиннее {v1} символов', { v0: t('Пароль'), v1: MAX_PASSWORD_LENGTH })),
      { status: 400 },
    );
  }
  const salt = randomBytes(SALT_BYTES);
  const derived = await scrypt(plain, salt, KEYLEN, { N, r: R, p: P, maxmem: MAXMEM });
  return `scrypt$${N}$${R}$${P}$${salt.toString('hex')}$${derived.toString('hex')}`;
}

/**
 * Проверить пароль против сохранённого хеша. Никогда не бросает: некорректный
 * формат хеша или пустой хеш → false. Сравнение через timingSafeEqual.
 */
export async function verifyPassword(plain: string, stored: string | null | undefined): Promise<boolean> {
  if (!stored || plain.length > MAX_PASSWORD_LENGTH) return false;
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const n = Number(parts[1]), r = Number(parts[2]), p = Number(parts[3]);
  const saltHex = parts[4]!, hashHex = parts[5]!;
  if (!Number.isFinite(n) || !Number.isFinite(r) || !Number.isFinite(p)) return false;

  let salt: Buffer, expected: Buffer;
  try {
    salt = Buffer.from(saltHex, 'hex');
    expected = Buffer.from(hashHex, 'hex');
  } catch {
    return false;
  }
  if (expected.length === 0) return false;

  let derived: Buffer;
  try {
    derived = await scrypt(plain, salt, expected.length, { N: n, r, p, maxmem: MAXMEM });
  } catch {
    return false;
  }
  return derived.length === expected.length && timingSafeEqual(derived, expected);
}

/**
 * Нужно ли пере-хешировать пароль: true, если cost-параметр N в сохранённом хеше
 * меньше текущего целевого N (см. константу N выше). Вызывается при входе ПОСЛЕ
 * успешной verifyPassword — старые хеши (N=2^14) → true → login их прозрачно
 * пере-хеширует. Некорректный/пустой формат → false (нечего и незачем ре-хешировать).
 */
export function needsRehash(stored: string | null | undefined): boolean {
  if (!stored) return false;
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const n = Number(parts[1]);
  if (!Number.isFinite(n)) return false;
  return n < N;
}
