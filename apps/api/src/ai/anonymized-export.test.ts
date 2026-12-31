import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  accountId: vi.fn(),
}));

vi.mock('../db.js', () => ({ pool: { query: mocks.query } }));
vi.mock('../metamodel.js', () => ({ accountId: mocks.accountId }));

import { anonymizeText, buildAnonymizedExport } from './anonymized-export.js';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.accountId.mockResolvedValue(1);
});

describe('anonymized-export HMAC pseudonymization', () => {
  it('anonymizeText использует HMAC-соль и не совпадает с несолёным sha256', () => {
    const unsalted = 'rec_' + createHash('sha256').update('rec:1042').digest('hex').slice(0, 10);

    const a = anonymizeText('Запись #1042 и повтор #1042', [], new Map(), 'salt-a');
    const b = anonymizeText('Запись #1042 и повтор #1042', [], new Map(), 'salt-b');

    const matchesA = a.match(/#rec_[0-9a-f]{10}/g) ?? [];
    const matchesB = b.match(/#rec_[0-9a-f]{10}/g) ?? [];

    expect(matchesA).toHaveLength(2);
    expect(matchesA[0]).toBe(matchesA[1]);
    expect(matchesB).toHaveLength(2);
    expect(matchesB[0]).toBe(matchesB[1]);
    expect(matchesA[0]).not.toBe(matchesB[0]);
    expect(matchesA[0]).not.toBe(`#${unsalted}`);
    expect(matchesB[0]).not.toBe(`#${unsalted}`);
  });

  it('buildAnonymizedExport генерирует новую случайную соль на каждый запуск, сохраняя стабильность внутри одного файла', async () => {
    const mockDbForExport = () => {
      mocks.query
        .mockResolvedValueOnce({ rows: [{ value: true }] }) // exportOptIn
        .mockResolvedValueOnce({ rows: [] }) // users dict
        .mockResolvedValueOnce({ rows: [] }) // orgs dict
        .mockResolvedValueOnce({
          rows: [
            {
              id: 77,
              prompt: 'Проверь задачу #1042',
              answer: 'Задача #1042 готова',
              history: [],
              tools: [],
              tool_trace: [{ recordId: 1042 }],
              proposals: [],
              provider: 'openai',
              model: 'gpt-4o-mini',
              feedback_rating: null,
              feedback_reason: null,
              latency_ms: 120,
              prompt_tokens: 10,
              completion_tokens: 5,
            },
            {
              id: 78,
              prompt: 'Связана с #1042',
              answer: 'Ок',
              history: [],
              tools: [],
              tool_trace: [],
              proposals: [],
              provider: 'openai',
              model: 'gpt-4o-mini',
              feedback_rating: null,
              feedback_reason: null,
              latency_ms: 80,
              prompt_tokens: 8,
              completion_tokens: 2,
            },
          ],
        });
    };

    mockDbForExport();
    const run1 = await buildAnonymizedExport();
    mockDbForExport();
    const run2 = await buildAnonymizedExport();

    expect(run1.enabled).toBe(true);
    expect(run1.lines).toBe(2);
    expect(run2.lines).toBe(2);

    const rows1 = run1.jsonl.trim().split('\n').map((l) => JSON.parse(l) as { id: string; messages: Array<{ content: string }> });
    const rows2 = run2.jsonl.trim().split('\n').map((l) => JSON.parse(l) as { id: string; messages: Array<{ content: string }> });

    // Внутри одного экспорта псевдоним #1042 совпадает между трассами
    const rec1a = rows1[0]!.messages[0]!.content.match(/#rec_[0-9a-f]{10}/)?.[0];
    const rec1b = rows1[1]!.messages[0]!.content.match(/#rec_[0-9a-f]{10}/)?.[0];
    expect(rec1a).toBeTruthy();
    expect(rec1a).toBe(rec1b);

    // Между двумя запусками псевдонимы и trace id отличаются
    const rec2a = rows2[0]!.messages[0]!.content.match(/#rec_[0-9a-f]{10}/)?.[0];
    expect(rec2a).toBeTruthy();
    expect(rec2a).not.toBe(rec1a);
    expect(rows1[0]!.id).not.toBe(rows2[0]!.id);
  });
});
