// Черновик комментария живёт по записи и переживает закрытие карточки.
//
// Было (GitLab #88, QA 19.10.2026): набрали комментарий, не отправили, нажали
// «Закрыть карточку» — карточка закрылась без вопроса, а при повторном
// открытии текста не было. То же при переключении на другую запись и на
// другую вкладку карточки: редактор пересоздавался пустым.
//
// Стало: каждое изменение черновика сохраняется в localStorage под номером
// записи и возвращается, когда запись открывают снова; отправка его стирает.
// Хранилище браузера — удобство одного человека на одном устройстве: нет
// доступа (приватный режим) — работает как раньше, без черновиков.

/** Сколько живёт брошенный черновик: дольше двух недель он скорее мусор. */
export const DRAFT_TTL_MS = 14 * 24 * 60 * 60 * 1000;

const PREFIX = 'avateam.comment-draft.';

export interface DraftStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

interface StoredDraft { html: string; savedAt: number }

/** localStorage, если он доступен; иначе null — черновики просто не хранятся. */
export function browserDraftStore(): DraftStore | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function draftKeyOf(recordId: number): string {
  return `${PREFIX}${recordId}`;
}

/** Сохранить черновик; пустой — стереть, чтобы не возвращать пустоту. */
export function saveDraft(store: DraftStore | null, key: string, html: string, text: string, now = Date.now()): void {
  if (!store) return;
  try {
    if (!text.trim()) { store.removeItem(key); return; }
    store.setItem(key, JSON.stringify({ html, savedAt: now } satisfies StoredDraft));
  } catch {
    // Переполнено или запрещено — черновик не сохранится, ввод продолжается.
  }
}

/** Черновик записи или null: нет, испорчен или старше DRAFT_TTL_MS. */
export function loadDraft(store: DraftStore | null, key: string, now = Date.now()): string | null {
  if (!store) return null;
  try {
    const raw = store.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredDraft>;
    if (typeof parsed.html !== 'string' || typeof parsed.savedAt !== 'number') return null;
    if (now - parsed.savedAt > DRAFT_TTL_MS) { store.removeItem(key); return null; }
    return parsed.html;
  } catch {
    return null;
  }
}

export function clearDraft(store: DraftStore | null, key: string): void {
  if (!store) return;
  try { store.removeItem(key); } catch { /* см. saveDraft */ }
}

/**
 * Закрывать ли карточку по Esc.
 *
 * Esc закрывает карточку, только когда его никто не обработал раньше: диалог,
 * меню и подсказка упоминаний закрываются сами и помечают событие
 * (defaultPrevented). В обычных полях (название, поля записи) Esc — отмена
 * правки поля, а не закрытие карточки. Из редактора комментария — можно:
 * черновик сохранён и вернётся.
 */
export function escClosesCard(e: Pick<KeyboardEvent, 'key' | 'defaultPrevented' | 'isComposing' | 'target'>): boolean {
  if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return false;
  const el = e.target as (Partial<HTMLElement> & { closest?: (s: string) => Element | null }) | null;
  if (!el || typeof el.closest !== 'function') return true;
  if (el.closest('[data-comment-composer]')) return true;
  const tag = (el.tagName ?? '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return false;
  if (el.isContentEditable) return false;
  return !el.closest('[role="dialog"], [role="menu"], [role="listbox"]');
}
