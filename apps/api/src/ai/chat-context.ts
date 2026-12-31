import {
  estimateYarTokens, yarHistoryTokenLimit, YAR_CONTEXT_TOKENS, YAR_HISTORY_MESSAGE_SHARE,
} from './yar-adapter.js';
/** Прошлая реплика разговора — память для следующего вопроса. */
export interface PriorMessage {
  role: 'user' | 'assistant';
  content: string;
  /** #629: действия, предложенные ассистентом, с актуальным статусом. */
  actions?: readonly { tool?: string; title?: string; executed?: boolean }[];
}

const CHAT_HISTORY_MAX_CHARS = 12_000;
const CHAT_HISTORY_MESSAGE_MAX_CHARS = 4_000;

/** Краткая сводка действий: без полных аргументов, чтобы не раздувать контекст. */
function actionsSummary(actions: PriorMessage['actions']): string {
  if (!Array.isArray(actions) || actions.length === 0) return '';
  const shown = actions.slice(0, 8).map((a) => {
    const title = String(a.title ?? a.tool ?? 'действие').replace(/\s+/g, ' ').slice(0, 160);
    const status = a.executed === true ? 'выполнено' : 'ожидает подтверждения, не выполнено';
    return '- ' + title + ' — ' + status;
  });
  if (actions.length > 8) shown.push('- ещё действий: ' + String(actions.length - 8));
  return '\n[Действия ассистента:\n' + shown.join('\n') + '\n]';
}

/** Последние реплики помещаются в контекст по сумме символов, а не только по числу. */
export function boundedHistory(history: readonly PriorMessage[], maxChars = CHAT_HISTORY_MAX_CHARS): PriorMessage[] {
  const result: PriorMessage[] = [];
  let remaining = maxChars;
  for (let i = history.length - 1; i >= 0 && remaining > 0; i--) {
    const message = history[i];
    if (!message) continue;
    const summary = message.role === 'assistant' ? actionsSummary(message.actions) : '';
    const limit = summary ? CHAT_HISTORY_MESSAGE_MAX_CHARS - summary.length : CHAT_HISTORY_MESSAGE_MAX_CHARS;
    const body = message.content.length > limit
      ? '…' + message.content.slice(-limit)
      : message.content;
    const clipped = body + summary;
    if (clipped.length > remaining) break;
    result.unshift({ role: message.role, content: clipped });
    remaining -= clipped.length;
  }
  return result;
}

/** Наибольшая длина начала строки, при которой оценка токенов не больше limit. */
function clipToTokens(text: string, limit: number): string {
  if (estimateYarTokens(text) <= limit) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (estimateYarTokens(text.slice(0, mid)) <= limit) lo = mid;
    else hi = mid - 1;
  }
  return text.slice(0, lo);
}

/** Наибольшая длина конца строки, при которой оценка токенов не больше limit. */
function clipTailToTokens(text: string, limit: number): string {
  if (estimateYarTokens(text) <= limit) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (estimateYarTokens(text.slice(text.length - mid)) <= limit) lo = mid;
    else hi = mid - 1;
  }
  return text.slice(text.length - lo);
}

const MESSAGE_OVERHEAD_TOKENS = 4;

/**
 * История YAR: последние реплики в пределах лимита истории для окна контекста
 * (3000 токенов при 8192, 1500 при 4096). Старые реплики отбрасываются первыми.
 */
export function boundedYarHistory(
  history: readonly PriorMessage[],
  contextTokens = YAR_CONTEXT_TOKENS,
): PriorMessage[] {
  const historyLimit = yarHistoryTokenLimit(contextTokens);
  const messageLimit = Math.floor(historyLimit * YAR_HISTORY_MESSAGE_SHARE);
  const result: PriorMessage[] = [];
  let remaining = historyLimit;
  for (let i = history.length - 1; i >= 0 && remaining > MESSAGE_OVERHEAD_TOKENS; i--) {
    const message = history[i];
    if (!message) continue;
    const limit = Math.min(messageLimit, remaining) - MESSAGE_OVERHEAD_TOKENS;
    if (result.length > 0 && limit < 40) break;
    let content = message.content;
    if (estimateYarTokens(content) > limit) {
      const marker = content.lastIndexOf('\n[Действия ассистента:');
      const suffix = marker >= 0 && content.length - marker <= 300 ? content.slice(marker) : '';
      if (suffix && estimateYarTokens(suffix) < limit - 1) {
        content = '…' + clipToTokens(content.slice(0, marker), limit - estimateYarTokens(suffix) - 1) + suffix;
      } else {
        content = '…' + clipTailToTokens(content, limit - 1);
      }
    }
    if (!content) continue;
    const cost = estimateYarTokens(content) + MESSAGE_OVERHEAD_TOKENS;
    if (cost > remaining && result.length > 0) break;
    result.unshift({ role: message.role, content });
    remaining -= cost;
  }
  return result;
}
