import { shallowReactive } from 'vue';

// В текущем API users.id — глобальный первичный ключ, однозначно задающий
// аккаунт и пользователя. Для досок без проекта оставляем отдельное значение.
interface QuickCardScope {
  projectId: number | null;
  boardId: number;
  columnId: number;
}

export function quickCardDraftKey(userId: number | undefined, { projectId, boardId, columnId }: QuickCardScope): string | null {
  const ids = projectId == null ? [userId, boardId, columnId] : [userId, boardId, columnId, projectId];
  if (!ids.every(id => id != null && Number.isSafeInteger(id) && id > 0)) {
    return null;
  }
  return `avateam.dev.quick-card.v1.${userId}.${projectId ?? 'no-project'}.${boardId}.${columnId}`;
}

export function readQuickCardDraft(key: string | null): string {
  if (!key) return '';
  try { return localStorage.getItem(key) ?? ''; } catch { return ''; }
}

// Пишем лишь текст. Вставленные заголовки авторизации и ссылки с ключами
// оставляем в памяти формы, как и при отключённом хранилище.
const hasCredentials = /\bbearer\s+|\b(?:authorization|(?:access[_-]?|refresh[_-]?)?token|api[_-]?key|password)\s*[:=]/i;
export function writeQuickCardDraft(key: string | null, text: string): boolean {
  if (!key) return false;
  try {
    if (!text.trim() || hasCredentials.test(text)) {
      localStorage.removeItem(key);
      return !text.trim();
    }
    localStorage.setItem(key, text);
    return true;
  } catch {
    return false;
  }
}

// Запрос переживает уход с доски. Держим его только в памяти текущей вкладки.
// Смена текста помечает запрос даже при повторном вводе того же названия.
interface Submission {
  key: string;
  sent: string;
  edited: boolean;
  created: boolean;
}
const submissions = shallowReactive(new Map<string, Submission>());

export function quickCardSubmission(key: string | null): Submission | undefined {
  return key ? submissions.get(key) : undefined;
}

export function beginQuickCardSubmission(key: string | null, sent: string): (created: boolean) => void {
  if (!key) return () => undefined;
  const request = { key, sent, edited: false, created: false };
  submissions.set(key, request);
  return created => {
    if (submissions.get(key) !== request) return;
    request.created = created;
    if (created && !request.edited) clearSentQuickCardDraft(key, sent);
    submissions.delete(key);
  };
}

/** Во время запроса пользователь мог уже открыть доску заново или в другой вкладке. */
export function clearSentQuickCardDraft(key: string | null, sent: string): void {
  if (key && readQuickCardDraft(key) === sent) writeQuickCardDraft(key, '');
}
