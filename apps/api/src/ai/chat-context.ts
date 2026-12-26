/** Прошлая реплика разговора — память для следующего вопроса. */
export interface PriorMessage {
  role: 'user' | 'assistant';
  content: string;
}

const CHAT_HISTORY_MAX_CHARS = 12_000;
const CHAT_HISTORY_MESSAGE_MAX_CHARS = 4_000;

/** Последние реплики помещаются в контекст по сумме символов, а не только по числу. */
export function boundedHistory(history: readonly PriorMessage[]): PriorMessage[] {
  const result: PriorMessage[] = [];
  let remaining = CHAT_HISTORY_MAX_CHARS;
  for (let i = history.length - 1; i >= 0 && remaining > 0; i--) {
    const message = history[i];
    if (!message) continue;
    const clipped = message.content.length > CHAT_HISTORY_MESSAGE_MAX_CHARS
      ? `…${message.content.slice(-CHAT_HISTORY_MESSAGE_MAX_CHARS)}`
      : message.content;
    if (clipped.length > remaining) break;
    result.unshift({ role: message.role, content: clipped });
    remaining -= clipped.length;
  }
  return result;
}
