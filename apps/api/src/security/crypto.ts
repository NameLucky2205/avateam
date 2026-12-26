// Симметричное шифрование секретов приложения (AES-256-GCM) — для чувствительных
// значений, которые нужно уметь расшифровать при использовании (SMTP-пароли внешних
// ящиков и т.п.), а не только сверять хеш. Ключ — из env APP_ENCRYPTION_KEY.
//
// Формат хранения: `enc:v1:<iv_b64>:<tag_b64>:<ciphertext_b64>`. Значения БЕЗ этого
// префикса считаются легаси-плейнтекстом и возвращаются как есть (обратная
// совместимость и плавная миграция: перешифровываются при следующей записи).
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';

const IS_PROD = process.env.NODE_ENV === 'production';
const PREFIX = 'enc:v1:';

/** 32-байтный ключ из env. hex(64) берётся как есть; иначе — scrypt-производная. */
function loadKey(): Buffer {
  const raw = (process.env.APP_ENCRYPTION_KEY || '').trim();
  if (!raw) {
    if (IS_PROD) {
      throw new Error('APP_ENCRYPTION_KEY не задан — обязателен для шифрования секретов в production');
    }
    // Детерминированный dev-фолбэк (НЕ использовать в проде).
    return scryptSync('avateam-dev-encryption-key', 'avateam-enc-salt', 32);
  }
  if (/^[0-9a-fA-F]{64}$/.test(raw)) return Buffer.from(raw, 'hex');
  return scryptSync(raw, 'avateam-enc-salt', 32);
}

const KEY = loadKey();

/** Похоже ли значение на уже зашифрованное нашим форматом. */
export function isEncrypted(value: string): boolean {
  return typeof value === 'string' && value.startsWith(PREFIX);
}

/** Зашифровать секрет. Пустая строка → пустая (пустой пароль не шифруем). */
export function encryptSecret(plain: string): string {
  if (!plain) return '';
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', KEY, iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${ct.toString('base64')}`;
}

/**
 * Расшифровать. Значение без префикса enc:v1: возвращается как есть (легаси-плейнтекст).
 * При повреждении/неверном ключе бросает — вызывающий решает, как обработать.
 */
export function decryptSecret(stored: string): string {
  if (!stored) return '';
  if (!isEncrypted(stored)) return stored; // легаси-плейнтекст
  const parts = stored.slice(PREFIX.length).split(':');
  if (parts.length !== 3) return '';
  const [ivB64, tagB64, ctB64] = parts;
  const decipher = createDecipheriv('aes-256-gcm', KEY, Buffer.from(ivB64!, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64!, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(ctB64!, 'base64')), decipher.final()]).toString('utf8');
}
