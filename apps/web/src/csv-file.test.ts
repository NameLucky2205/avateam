import { describe, expect, it } from 'vitest';
import { csvBlob, withBom } from './csv-file';

describe('CSV для Excel (GitLab #96)', () => {
  it('добавляет BOM, если его срезал Response.text()', () => {
    expect(withBom('Статус;Количество').charCodeAt(0)).toBe(0xfeff);
  });

  it('не удваивает BOM', () => {
    const once = withBom('a;b');
    expect(withBom(once)).toBe(once);
  });

  it('в файле первые байты — EF BB BF, тип text/csv', async () => {
    const blob = csvBlob('Сделка;1');
    expect(blob.type).toBe('text/csv;charset=utf-8');
    const bytes = new Uint8Array(await blob.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  });
});
