import { api, type MailConvertInput, type MailConvertResult } from '../api';
import { currentUser } from '../auth';
import { newIdempotencyKey } from '../records/single-flight';
import { t } from '@/i18n';

const STORAGE_KEY = 'avateam.mail.conversions.v1';
const DAY = 24 * 60 * 60 * 1000;
const LIMIT = 64;

interface Command { hash: string; key: string; expires: number }

function restore(): Map<string, Command> {
  const saved = new Map<string, Command>();
  try {
    const data: unknown = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? '[]');
    if (!Array.isArray(data)) return saved;
    for (const item of data.slice(-LIMIT)) {
      if (!item || typeof item.hash !== 'string' || !/^[a-f0-9]{64}$/.test(item.hash)
        || typeof item.key !== 'string' || !/^form-[a-zA-Z0-9_-]{3,123}$/.test(item.key)
        || !Number.isSafeInteger(item.expires) || item.expires <= Date.now() || item.expires > Date.now() + DAY) continue;
      const { hash, key, expires } = item;
      saved.set(hash, { hash, key, expires });
    }
  } catch {
    // Недоступное или повреждённое хранилище не мешает создать запись.
  }
  return saved;
}

const pending = restore();
function persist(): void {
  try {
    if (pending.size) sessionStorage.setItem(STORAGE_KEY, JSON.stringify([...pending.values()]));
    else sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // При запрете записи повтор в этой вкладке всё ещё работает до перезагрузки.
  }
}

async function fingerprint(signature: string): Promise<string | null> {
  try {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(signature));
    return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    return null;
  }
}

/** До подтверждения сервером одинаковая команда получает тот же ключ даже после обновления вкладки. */
export function conversionRequest() {
  // Без WebCrypto исходная подпись остаётся только в памяти формы.
  const local = new Map<string, Command>();
  return async (messageId: number, input: MailConvertInput): Promise<MailConvertResult> => {
    const userId = currentUser.value?.id;
    const signature = JSON.stringify([userId, messageId, input], Object.keys(input).sort());
    const hash = await fingerprint(signature);
    if (!userId || currentUser.value?.id !== userId) throw new Error(t('Пользователь изменился. Откройте письмо заново.'));
    const commands = hash ? pending : local;
    const id = hash ?? signature;
    const now = Date.now();
    for (const [k, item] of commands) if (item.expires <= now) commands.delete(k);
    const command = commands.get(id) ?? { hash: id, key: newIdempotencyKey(), expires: now + DAY };
    commands.set(id, command);
    if (commands.size > LIMIT) commands.delete(commands.keys().next().value!);
    if (hash) persist();
    const result = await api.mail.convert(messageId, { ...input, requestKey: command.key });
    if (commands.get(id) === command) {
      commands.delete(id);
      if (hash) persist();
    }
    return result;
  };
}
