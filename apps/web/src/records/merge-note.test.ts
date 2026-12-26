// След объединения в ленте цели (GitLab #90): QA искал «присоединено #60798»
// в «Комментариях», а строка жила только в «Все действия».
import { describe, test, expect } from 'vitest';
import { isMergeNote, systemActionText, type RecordAction } from './record-detail';

const action = (over: Partial<RecordAction>): RecordAction => ({
  id: 1, type: 'system', direction: null, channel: null, text: null,
  payload: null, authorId: 1, createdAt: '2026-10-19T12:00:00.000Z', ...over,
});

const naming = { status: () => null, field: (k: string) => k };

describe('isMergeNote', () => {
  test('отметка «присоединил запись #…» — след объединения, её видно и в «Комментариях»', () => {
    const note = action({ text: 'присоединил запись #60798 «Дубль»', payload: { kind: 'merge', fromId: 60798 } });
    expect(isMergeNote(note)).toBe(true);
    expect(systemActionText(note, naming)).toBe('присоединил запись #60798 «Дубль»');
  });

  test('прочие служебные действия и комментарии — нет', () => {
    expect(isMergeNote(action({ payload: { kind: 'assignee' } }))).toBe(false);
    expect(isMergeNote(action({ type: 'comment', payload: { kind: 'merge' } }))).toBe(false);
    expect(isMergeNote(action({ payload: null }))).toBe(false);
  });
});
