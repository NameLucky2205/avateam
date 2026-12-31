import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';

// Проход скачивания файлов без базы: захват строк — заглушка, которую тест
// отпускает сам, когда нужно.
const { bypassQuery, poolQuery, putFile } = vi.hoisted(() => ({
  bypassQuery: vi.fn(),
  poolQuery: vi.fn(),
  putFile: vi.fn(),
}));
vi.mock('../../db.js', () => ({
  bypassQuery,
  pool: { query: poolQuery },
  runWithAccount: (_acc: number, fn: () => Promise<unknown>) => fn(),
}));
vi.mock('../../files/storage.js', () => ({ putFile }));

const { channelFilesTick } = await import('./files.js');

describe('channelFilesTick — проход не запускается поверх идущего', () => {
  it('пока первый проход ждёт, второй сразу выходит и строк не захватывает', async () => {
    let release: (v: { rows: unknown[] }) => void = () => undefined;
    bypassQuery.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));

    const first = channelFilesTick();
    expect(await channelFilesTick()).toBe(0);
    expect(bypassQuery).toHaveBeenCalledTimes(1);

    release({ rows: [] });
    expect(await first).toBe(0);

    bypassQuery.mockResolvedValueOnce({ rows: [] });
    await channelFilesTick();
    expect(bypassQuery).toHaveBeenCalledTimes(2);
  });

  it('захват — одним UPDATE с арендой и SKIP LOCKED: второй процесс тех же строк не увидит', async () => {
    bypassQuery.mockResolvedValueOnce({ rows: [] });
    await channelFilesTick();
    const sql = String(bypassQuery.mock.calls.at(-1)?.[0]);
    expect(sql).toMatch(/UPDATE channel_file_queue/);
    expect(sql).toMatch(/FOR UPDATE SKIP LOCKED/);
    expect(sql).toMatch(/next_try_at = now\(\) \+ make_interval/);
  });

  it('пропускает загруженные файлы каналов через sanitizeUploadedAttachmentMime перед записью в record_attachments', async () => {
    const htmlPayload = Buffer.from('<html><script>alert(1)</script></html>');
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'image/png' }).end(htmlPayload);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;

    try {
      putFile.mockResolvedValueOnce({ size: htmlPayload.length, storageKey: 'aa/bb/hash', sha256: 'hash' });
      poolQuery
        .mockResolvedValueOnce({ rows: [{ id: 501 }] }) // INSERT record_attachments
        .mockResolvedValueOnce({ rows: [] }) // UPDATE channel_file_queue
        .mockResolvedValueOnce({ rows: [] }); // UPDATE record_actions
      bypassQuery.mockResolvedValueOnce({
        rows: [{
          id: 1,
          accountId: 1,
          recordId: 42,
          actionId: 99,
          botId: null,
          channel: 'wazzup',
          fileIndex: 0,
          file: { kind: 'photo', ref: `http://127.0.0.1:${port}/fake.png`, mime: 'image/png' },
          attempts: 0,
        }],
      });

      expect(await channelFilesTick()).toBe(1);
      const insertCall = poolQuery.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO record_attachments'));
      expect(insertCall).toBeTruthy();
      const params = insertCall?.[1] as unknown[];
      // 4-й параметр — mime_type: поддельный image/png с HTML-байтами обезврежен в application/octet-stream
      expect(params[3]).toBe('application/octet-stream');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
