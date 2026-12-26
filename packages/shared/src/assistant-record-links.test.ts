import { describe, it, expect } from 'vitest';
import { normalizeAssistantRecordLinks as normalize } from './assistant-record-links';
describe('assistant record links', () => {
  it('replaces the invented ERP address with a known record number', () => {
    expect(normalize('Вот ссылка: https://erp.example.com/tracker/record/60225.', [60225])).toBe('Вот ссылка: #60225.');
  });
  it('handles markdown, current paths, relative paths and URL parameters', () => {
    expect(normalize('[Открыть](https://wrong.test/record/60225?tab=feed) и /record/60225', [60225])).toBe('#60225 и #60225');
  });
  it('preserves outside sources and unrelated record IDs', () => {
    const text='https://docs.test/guide https://other.test/record/99 https://other.test/record/60225/file';
    expect(normalize(text,[60225])).toBe(text);
  });
  it('does not treat unsafe schemes or non-integer IDs as ERP navigation', () => {
    expect(normalize('[x](javascript:alert(1)) /record/60225abc', [60225])).toBe('[x](javascript:alert(1)) /record/60225abc');
  });
});
