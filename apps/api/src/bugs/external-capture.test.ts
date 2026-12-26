import { beforeEach, describe, expect, it } from 'vitest';
import { bypassQuery, pool, runWithAccount } from '../db.js';
import { accountId } from '../metamodel.js';
import { sniffVideoMime } from './files.js';
import {
  authenticateCaptureToken,
  createCaptureToken,
  ingestExternalBugCapture,
  isOriginAllowedForCapture,
  listCaptureTokens,
  normalizeAllowedOrigins,
  resetExternalCaptureRateLimits,
  revokeCaptureToken,
} from './external-capture.js';

const WEBM_SAMPLE = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0xf7, 0x81, 0x01]);
// Минимальный валидный 1x1 PNG
const PNG_SAMPLE_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

describe('Инструменты «Снять баг» (#349): WebM, токены и внешний захват (PostgreSQL)', () => {
  beforeEach(() => {
    resetExternalCaptureRateLimits();
  });

  it('распознаёт WebM по EBML-сигнатуре и отклоняет подмену MIME', () => {
    expect(sniffVideoMime(WEBM_SAMPLE)).toBe('video/webm');
    expect(sniffVideoMime(Buffer.from('<html><script>alert(1)</script></html>'))).toBeNull();
    expect(sniffVideoMime(Buffer.from(PNG_SAMPLE_B64, 'base64'))).toBeNull();
  });

  it('валидирует allowedOrigins без wildcard, путей и параметров', () => {
    expect(normalizeAllowedOrigins(['https://staging.example.com/', 'http://localhost:3000'])).toEqual([
      'https://staging.example.com',
      'http://localhost:3000',
    ]);
    expect(() => normalizeAllowedOrigins(['*'])).toThrow();
    expect(() => normalizeAllowedOrigins(['https://staging.example.com/path'])).toThrow();
    expect(() => normalizeAllowedOrigins(['https://staging.example.com/?q=1'])).toThrow();
    expect(() => normalizeAllowedOrigins(['javascript:alert(1)'])).toThrow();
  });

  it('строго проверяет origin при внешнем захвате', () => {
    expect(isOriginAllowedForCapture('https://staging.example.com', ['https://staging.example.com'])).toBe(true);
    expect(isOriginAllowedForCapture('https://evil.example', ['https://staging.example.com'])).toBe(false);
    expect(isOriginAllowedForCapture('chrome-extension://abcdefghijklmnop', [])).toBe(true);
    expect(isOriginAllowedForCapture('https://evil.example', [])).toBe(false);
  });

  it('создаёт токен (хранит только sha256), принимает внешний баг с видео и привязывает файлы к задаче Входящих', async () => {
    const acc = await accountId();
    const userRow = (await bypassQuery(
      `SELECT id, role FROM users WHERE account_id = $1 AND status = 'active' AND is_staff = true ORDER BY CASE WHEN role = 'owner' THEN 0 ELSE 1 END, id LIMIT 1`,
      [acc],
    )).rows[0] as { id: number; role: 'owner' | 'admin' | 'member' } | undefined;
    expect(userRow).toBeTruthy();
    const viewer = { userId: Number(userRow!.id), role: userRow!.role, isStaff: true };

    await runWithAccount(acc, async () => {
      // Проверяем ENABLE + FORCE RLS на bug_capture_tokens
      const rls = (await bypassQuery(
        `SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'bug_capture_tokens'`,
      )).rows[0] as { relrowsecurity: boolean; relforcerowsecurity: boolean };
      expect(rls.relrowsecurity).toBe(true);
      expect(rls.relforcerowsecurity).toBe(true);

      const { token, item } = await createCaptureToken(viewer, {
        name: 'QA Staging Stand',
        allowedOrigins: ['https://staging.example.com'],
      });
      expect(token.startsWith('bugcap_')).toBe(true);

      // В БД хранится только SHA-256, plaintext нет
      const rawRow = (await bypassQuery(`SELECT token_hash FROM bug_capture_tokens WHERE id = $1`, [item.id])).rows[0] as { token_hash: string };
      expect(rawRow.token_hash).not.toBe(token);
      expect(rawRow.token_hash).toMatch(/^[a-f0-9]{64}$/);

      const listed = await listCaptureTokens(viewer);
      expect(listed.some((t) => t.id === item.id)).toBe(true);

      const auth = await authenticateCaptureToken(token);
      expect(auth?.tokenId).toBe(item.id);

      // Отправляем баг с поддельным видео → 400
      await expect(ingestExternalBugCapture(auth!, {
        description: 'Поддельный файл',
        createIntakeTask: false,
        diagnostics: {},
        videoBase64: Buffer.from('not-a-webm-file').toString('base64'),
      })).rejects.toMatchObject({ status: 400 });

      // Отправляем валидный баг со скриншотом, WebM-видео и секретом в консоли → создаётся задача в «Входящих» с привязанными вложениями
      const created = await ingestExternalBugCapture(auth!, {
        description: 'Тест внешнего захвата #349 с видео и скриншотом',
        steps: '1. Открыть стенд\n2. Нажать кнопку',
        expected: 'Стенд отвечает 200',
        createIntakeTask: true,
        diagnostics: {
          url: 'https://staging.example.com/labs/42?secret=leak',
          consoleTail: [{ kind: 'console.error', time: 'now', text: 'Bearer supersecrettoken123456' }],
          recordingDurationSec: 18,
        },
        screenshot: `data:image/png;base64,${PNG_SAMPLE_B64}`,
        videoBase64: `data:video/webm;base64,${WEBM_SAMPLE.toString('base64')}`,
      });
      expect(created.id).toBeGreaterThan(0);
      expect(created.taskId).toBeGreaterThan(0);

      // Секрет в диагностике вычищен
      const repRow = (await pool.query(`SELECT diagnostics FROM bug_reports WHERE id = $1`, [created.id])).rows[0] as { diagnostics: Record<string, unknown> };
      expect(JSON.stringify(repRow.diagnostics)).not.toContain('supersecrettoken');
      expect(repRow.diagnostics.url).toBe('https://staging.example.com/labs');

      // Вложения (скриншот + WebM) автоматически привязаны к задаче во «Входящих»
      const atts = (await pool.query(
        `SELECT filename, mime_type AS "mimeType", source FROM record_attachments WHERE record_id = $1 AND source = 'bug_report' ORDER BY id`,
        [created.taskId],
      )).rows as Array<{ filename: string; mimeType: string; source: string }>;
      expect(atts.some((a) => a.mimeType === 'image/png')).toBe(true);
      expect(atts.some((a) => a.mimeType === 'video/webm')).toBe(true);

      // Отзыв токена закрывает доступ немедленно
      expect(await revokeCaptureToken(viewer, item.id)).toBe(true);
      expect(await authenticateCaptureToken(token)).toBeNull();

      // Очистка тестовых артефактов
      await bypassQuery(`DELETE FROM bug_report_files WHERE report_id = $1`, [created.id]);
      await bypassQuery(`DELETE FROM bug_reports WHERE id = $1`, [created.id]);
      await bypassQuery(`DELETE FROM dev_intake_state WHERE record_id = $1`, [created.taskId]);
      await bypassQuery(`DELETE FROM record_attachments WHERE record_id = $1`, [created.taskId]);
      await bypassQuery(`DELETE FROM records WHERE id = $1`, [created.taskId]);
      await bypassQuery(`DELETE FROM bug_capture_tokens WHERE id = $1`, [item.id]);
    });
  });
});
