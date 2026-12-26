// GitLab #88: неотправленный комментарий не теряется при закрытии карточки,
// Esc закрывает карточку, а подсказка «Постановщик» не обещает несуществующее.
import { describe, test, expect } from 'vitest';
import {
  DRAFT_TTL_MS, clearDraft, draftKeyOf, escClosesCard, loadDraft, saveDraft, type DraftStore,
} from './comment-draft';
import { FIELD_HINTS } from './field-hints';

function memoryStore(): DraftStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => { data.set(k, v); },
    removeItem: (k) => { data.delete(k); },
  };
}

describe('черновик комментария по записи', () => {
  const key = draftKeyOf(60792);

  test('набранное возвращается при повторном открытии той же записи', () => {
    const store = memoryStore();
    saveDraft(store, key, '<p>не забыть</p>', 'не забыть', 1000);
    expect(loadDraft(store, key, 2000)).toBe('<p>не забыть</p>');
    expect(loadDraft(store, draftKeyOf(1), 2000)).toBeNull();
  });

  test('пустой текст стирает черновик, отправка — тоже', () => {
    const store = memoryStore();
    saveDraft(store, key, '<p>x</p>', 'x');
    saveDraft(store, key, '<p></p>', '   ');
    expect(store.data.size).toBe(0);
    saveDraft(store, key, '<p>x</p>', 'x');
    clearDraft(store, key);
    expect(loadDraft(store, key)).toBeNull();
  });

  test('старый и испорченный черновик не возвращается', () => {
    const store = memoryStore();
    saveDraft(store, key, '<p>давно</p>', 'давно', 0);
    expect(loadDraft(store, key, DRAFT_TTL_MS + 1)).toBeNull();
    expect(store.data.size).toBe(0);
    store.setItem(key, '{не json');
    expect(loadDraft(store, key)).toBeNull();
  });

  test('без хранилища (приватный режим) — молча без черновиков', () => {
    expect(() => saveDraft(null, key, '<p>x</p>', 'x')).not.toThrow();
    expect(loadDraft(null, key)).toBeNull();
    const broken: DraftStore = {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('quota'); },
      removeItem: () => { throw new Error('denied'); },
    };
    expect(() => saveDraft(broken, key, '<p>x</p>', 'x')).not.toThrow();
    expect(loadDraft(broken, key)).toBeNull();
  });
});

describe('Esc закрывает карточку', () => {
  const target = (tag: string, opts: { editable?: boolean; inside?: string } = {}) => ({
    tagName: tag,
    isContentEditable: opts.editable ?? false,
    closest: (sel: string) => (opts.inside && sel.includes(opts.inside) ? ({} as Element) : null),
  }) as unknown as EventTarget;
  const esc = (t: EventTarget | null, extra: Partial<KeyboardEvent> = {}) =>
    ({ key: 'Escape', defaultPrevented: false, isComposing: false, target: t, ...extra });

  test('с карточки и из редактора комментария — закрывает', () => {
    expect(escClosesCard(esc(target('DIV')))).toBe(true);
    expect(escClosesCard(esc(target('DIV', { editable: true, inside: '[data-comment-composer]' })))).toBe(true);
  });

  test('в поле ввода, в другом редакторе и в открытом меню — нет', () => {
    expect(escClosesCard(esc(target('INPUT')))).toBe(false);
    expect(escClosesCard(esc(target('TEXTAREA')))).toBe(false);
    expect(escClosesCard(esc(target('DIV', { editable: true })))).toBe(false);
    expect(escClosesCard(esc(target('DIV', { inside: '[role="dialog"]' })))).toBe(false);
  });

  test('Esc уже обработан (подсказка упоминаний, диалог) или идёт набор IME — нет', () => {
    expect(escClosesCard(esc(target('DIV'), { defaultPrevented: true }))).toBe(false);
    expect(escClosesCard(esc(target('DIV'), { isComposing: true }))).toBe(false);
    expect(escClosesCard(esc(target('DIV'), { key: 'Enter' }))).toBe(false);
  });
});

describe('подсказка «Постановщик» (T-16)', () => {
  test('в полной карточке не обещает кнопку «сменить», в карточке «Разработки» — объясняет её', () => {
    expect(FIELD_HINTS.author).not.toContain('сменить');
    expect(FIELD_HINTS.authorChange).toContain('«сменить»');
  });
});
