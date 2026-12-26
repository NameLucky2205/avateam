/**
 * Режим «Чат» в чтении ветки (GitLab #175): письмо — пузырь с новым текстом,
 * цитаты и подпись свёрнуты. Письмо с вёрсткой и рассылка остаются карточкой.
 */
import type { MailMessageDetail } from '../api';

export type ThreadMode = 'cards' | 'chat';
const STORAGE_KEY = 'avateam.mail.threadMode';

/** Выбор режима запоминается: человек читает почту одним способом. */
export function readThreadMode(storage: Pick<Storage, 'getItem'> | null = globalThis.localStorage ?? null): ThreadMode {
  try {
    return storage?.getItem(STORAGE_KEY) === 'chat' ? 'chat' : 'cards';
  } catch {
    // Хранилище закрыто (приватный режим) — режим по умолчанию, чтение не ломаем.
    return 'cards';
  }
}

export function writeThreadMode(mode: ThreadMode, storage: Pick<Storage, 'setItem'> | null = globalThis.localStorage ?? null): void {
  try {
    storage?.setItem(STORAGE_KEY, mode);
  } catch {
    // Не сохранилось — режим действует до закрытия вкладки.
  }
}

/** Письмо показываем пузырём: режим «Чат», сервер разрешил и «Оригинал» не открыт. */
export function isBubble(message: Pick<MailMessageDetail, 'id' | 'chat'>, mode: ThreadMode, originals: ReadonlySet<number>): boolean {
  return mode === 'chat' && message.chat?.chat === true && !originals.has(message.id);
}
