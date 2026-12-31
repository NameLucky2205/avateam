import { afterEach, describe, expect, it, vi } from 'vitest';
import { bypassQuery, pool, runWithAccount } from '../db.js';
import { accountId } from '../metamodel.js';
import { sniffVideoMime } from './files.js';
import {
  authenticateCaptureToken,
  createCaptureToken,
  createCaptureTokenSchema,
  decodeCaptureVideo,
  enforceCaptureRateLimit,
  ingestExternalBugCapture,
  isOriginAllowedForCapture,
  listCaptureTokens,
  normalizeAllowedOrigins,
  revokeCaptureToken,
  type AuthenticatedCaptureToken,
} from './external-capture.js';

const SLOW = { timeout: 60_000 };
const STAGE = 'https://staging.example.com';
const EXTENSION = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';
const WEBM_SAMPLE = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0xf7, 0x81, 0x01]);
// Минимальный валидный 1x1 PNG
const PNG_SAMPLE_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

async function staffContext() {
  const acc = await accountId();
  const user = (await bypassQuery(
    `SELECT id, role FROM users WHERE account_id = $1 AND status = 'active' AND is_staff
       ORDER BY CASE WHEN role = 'owner' THEN 0 ELSE 1 END, id LIMIT 1`,
    [acc],
  )).rows[0] as { id: number; role: 'owner' | 'admin' | 'member' } | undefined;
  if (!user) throw new Error('В тестовой базе нет активного сотрудника');
  return { acc, viewer: { userId: Number(user.id), role: user.role, isStaff: true } };
}

describe('Инструменты «Снять баг» (#349, #465): WebM, токены и внешний захват (PostgreSQL)', () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it('распознаёт WebM по EBML-сигнатуре и отклоняет подмену MIME', () => {
    expect(sniffVideoMime(WEBM_SAMPLE)).toBe('video/webm');
    expect(sniffVideoMime(Buffer.from('<html><script>alert(1)</script></html>'))).toBeNull();
    expect(sniffVideoMime(Buffer.from(PNG_SAMPLE_B64, 'base64'))).toBeNull();
  });

  it('принимает 20 МБ WebM с префиксом data URL и отвергает лишний байт даже при равной длине base64', () => {
    const max = 20 * 1024 * 1024;
    const bytes = Buffer.alloc(max + 1);
    WEBM_SAMPLE.copy(bytes);
    const prefix = 'data:video/webm;codecs=vp8,opus;base64,';
    const exact = bytes.toString('base64', 0, max);
    const extra = bytes.toString('base64');
    expect(exact.length).toBe(extra.length);
    expect(decodeCaptureVideo(prefix + exact)).toHaveLength(max);
    expect(() => decodeCaptureVideo(prefix + extra)).toThrow(expect.objectContaining({ status: 413 }));
    expect(() => decodeCaptureVideo('')).toThrow(expect.objectContaining({ status: 413 }));
    expect(() => decodeCaptureVideo('data:video/mp4;base64,' + WEBM_SAMPLE.toString('base64'))).toThrow(
      expect.objectContaining({ status: 400 }),
    );
  });

  it('нормализует точные адреса сайтов и расширений, отклоняет неоднозначный ввод', () => {
    expect(normalizeAllowedOrigins([
      STAGE, 'https://STAGING.example.com:443/', 'http://localhost:3000', 'http://127.0.0.1', 'http://[::1]', EXTENSION,
    ])).toEqual([STAGE, 'http://localhost:3000', 'http://127.0.0.1', 'http://[::1]', EXTENSION]);
    for (const bad of [
      '', ' ', '*', 'null', 'https://*.example', 'https://＊.example', STAGE + '/a/..', STAGE + '/?q=1', STAGE + '#',
      'https://user:pass@staging.example.com/', 'javascript:alert(1)', 'http://public.example',
      'http://localhost.example', 'chrome-extension://abcdefghijklmnop', EXTENSION + 'z', EXTENSION + '/path',
    ]) {
      expect(() => normalizeAllowedOrigins([bad]), bad).toThrow();
    }
    expect(() => normalizeAllowedOrigins([])).toThrow();
    expect(createCaptureTokenSchema.safeParse({ name: 'QA' }).success).toBe(false);
    expect(createCaptureTokenSchema.safeParse({ name: 'QA', allowedOrigins: [] }).success).toBe(false);
  });

  it('запрещает пропущенный Origin, чужое расширение и расширение списка ключа через env', () => {
    vi.stubEnv('BUG_CAPTURE_ALLOWED_ORIGINS', `${STAGE}/,${EXTENSION},*,http://public.example`);
    for (const origin of [undefined, '', 'null', 'https://evil.example', 'http://public.example']) {
      expect(isOriginAllowedForCapture(origin, [STAGE])).toBe(false);
      expect(isOriginAllowedForCapture(origin, [])).toBe(false);
    }
    const otherExtension = 'chrome-extension://' + 'b'.repeat(32);
    expect(isOriginAllowedForCapture(STAGE, [EXTENSION])).toBe(false);
    expect(isOriginAllowedForCapture(EXTENSION, [STAGE])).toBe(false);
    expect(isOriginAllowedForCapture(EXTENSION, [EXTENSION])).toBe(true);
    expect(isOriginAllowedForCapture(otherExtension, [EXTENSION])).toBe(false);
    expect(isOriginAllowedForCapture(otherExtension, ['null'])).toBe(false);
    expect(isOriginAllowedForCapture(otherExtension, [])).toBe(false);
    expect(isOriginAllowedForCapture(STAGE, [])).toBe(true);
    expect(isOriginAllowedForCapture(EXTENSION, [])).toBe(true);
    vi.stubEnv('BUG_CAPTURE_ALLOWED_ORIGINS', '');
    expect(isOriginAllowedForCapture(EXTENSION, [])).toBe(false);
    expect(isOriginAllowedForCapture(STAGE, [])).toBe(false);
  });

  it('отказывает истёкшему токену и заново проверяет права после загрузки', SLOW, async () => {
    const { acc, viewer } = await staffContext();
    await runWithAccount(acc, async () => {
      const { token, item } = await createCaptureToken(viewer, { name: 'QA expiry', allowedOrigins: [STAGE] });
      try {
        expect(Date.parse(item.expiresAt) - Date.parse(item.createdAt)).toBe(90 * 86_400_000);
        expect((await listCaptureTokens(viewer)).find(t => t.id === item.id)?.expiresAt).toBe(item.expiresAt);
        const auth = await authenticateCaptureToken(token);
        expect(auth).toBeTruthy();
        const payload = { description: 'QA expiry ' + item.id, createIntakeTask: false, diagnostics: {} };
        await expect(ingestExternalBugCapture(auth!, payload, undefined)).rejects.toMatchObject({ status: 403 });
        await expect(ingestExternalBugCapture(auth!, payload, 'https://other.example')).rejects.toMatchObject({ status: 403 });
        await pool.query('UPDATE bug_capture_tokens SET expires_at = now() WHERE id = $1', [item.id]);
        expect(await authenticateCaptureToken(token)).toBeNull();
        await expect(ingestExternalBugCapture(auth!, payload, STAGE)).rejects.toMatchObject({ status: 401 });
        expect((await listCaptureTokens(viewer)).find(t => t.id === item.id)?.lastUsedAt).toBeNull();
        expect((await pool.query('SELECT id FROM bug_reports WHERE description = $1', [payload.description])).rowCount).toBe(0);
      } finally {
        await pool.query('DELETE FROM bug_capture_tokens WHERE id = $1', [item.id]);
      }
    });
  });

  it('выдаёт ключ стенда служебному сотруднику и отзывает доступ при смене настройки или роли', SLOW, async () => {
    const acc = await accountId();
    await runWithAccount(acc, async () => {
      const { id } = (await pool.query<{ id: number }>(
        `INSERT INTO users (account_id, login, name)
         VALUES ($1, 'qa-stand-' || gen_random_uuid(), 'QA stand') RETURNING id`, [acc],
      )).rows[0]!;
      const viewer = { userId: id, role: 'member' as const, isStaff: true };
      const spec = { name: 'QA stand', allowedOrigins: [STAGE] };
      try {
        vi.stubEnv('BUG_CAPTURE_STAND_USER_ID', '');
        const personal = await createCaptureToken(viewer, spec);
        vi.stubEnv('BUG_CAPTURE_STAND_USER_ID', String(id));
        expect(await authenticateCaptureToken(personal.token)).toBeNull();
        for (const bad of ['http://localhost', EXTENSION]) {
          await expect(createCaptureToken(viewer, { ...spec, allowedOrigins: [bad] })).rejects.toMatchObject({ status: 400 });
        }
        const { token } = await createCaptureToken(viewer, spec);
        expect(token).toMatch(/^bugstand_\d+_[0-9a-f]{48}$/);
        const auth = await authenticateCaptureToken(token);
        expect(auth?.viewer).toEqual(viewer);
        vi.stubEnv('BUG_CAPTURE_STAND_USER_ID', '');
        expect(await authenticateCaptureToken(token)).toBeNull();
        vi.stubEnv('BUG_CAPTURE_STAND_USER_ID', String(id + 1));
        expect(await authenticateCaptureToken(token)).toBeNull();
        vi.stubEnv('BUG_CAPTURE_STAND_USER_ID', String(id));
        await pool.query("UPDATE users SET role = 'admin' WHERE id = $1", [id]);
        expect(await authenticateCaptureToken(token)).toBeNull();
        await expect(createCaptureToken(viewer, spec)).rejects.toMatchObject({ status: 403 });
        await expect(ingestExternalBugCapture(auth!, {
          description: 'QA stand changed role', createIntakeTask: false, diagnostics: {},
        }, STAGE)).rejects.toMatchObject({ status: 401 });
      } finally {
        await pool.query('DELETE FROM users WHERE id = $1', [id]);
      }
    });
  });

  it('считает скользящие квоты по ключу и IP в PostgreSQL, включая одновременные запросы', SLOW, async () => {
    const { acc, viewer } = await staffContext();
    const ip = '192.0.2.19';
    const otherIp = '2001:db8::33';
    const ids: number[] = [];
    const keys: AuthenticatedCaptureToken[] = [];
    await runWithAccount(acc, async () => {
      try {
        for (let i = 0; i < 4; i++) {
          const { token, item } = await createCaptureToken(viewer, { name: 'QA rate ' + i, allowedOrigins: [STAGE] });
          ids.push(item.id);
          keys.push((await authenticateCaptureToken(token))!);
        }
        const request = (n: number, address: string) => enforceCaptureRateLimit(keys[n]!, address);
        await expect(enforceCaptureRateLimit(keys[0]!, undefined)).rejects.toMatchObject({ status: 503 });
        const attempts = await Promise.allSettled(Array.from({ length: 22 }, () => request(0, ip)));
        expect(attempts.filter(result => result.status === 'fulfilled')).toHaveLength(20);
        for (const result of attempts) {
          if (result.status === 'rejected') expect(result.reason).toMatchObject({ status: 429 });
        }
        await expect(request(0, otherIp)).rejects.toMatchObject({ status: 429 });

        // Разные токены за NAT и эквивалентные формы IP не увеличивают квоту.
        await Promise.all(Array.from({ length: 20 }, () => request(1, '::ffff:192.0.2.19')));
        await Promise.all(Array.from({ length: 19 }, () => request(2, '::ffff:c000:213')));
        const last = await Promise.allSettled([request(2, ip), request(3, ip)]);
        expect(last.filter(r => r.status === 'fulfilled')).toHaveLength(1);
        expect(last.find(r => r.status === 'rejected')).toMatchObject({ reason: { status: 429 } });
        await expect(request(3, ip)).rejects.toMatchObject({ status: 429 });
        const sql = 'SELECT ip_hash FROM bug_capture_admissions WHERE token_id = ANY($1)';
        const rows = (await pool.query<{ ip_hash: string }>(sql, [ids])).rows;
        expect(rows).toHaveLength(60);
        expect(new Set(rows.map(r => r.ip_hash)).size).toBe(1);
        expect(rows[0]!.ip_hash).toMatch(/^[a-f0-9]{64}$/);
        await runWithAccount(acc + 1, async () => {
          expect((await pool.query(sql, [ids])).rowCount).toBe(0);
        });
        await request(3, otherIp);

        // Выкидываем из окна только события первого токена, затем снова пропускаем его.
        await bypassQuery(
          "UPDATE bug_capture_admissions SET admitted_at = now() - interval '10 minutes' WHERE token_id = $1", [ids[0]],
        );
        await request(0, ip);
        expect((await pool.query(sql, [ids])).rowCount).toBe(42);
      } finally {
        await pool.query('DELETE FROM bug_capture_tokens WHERE id = ANY($1)', [ids]);
      }
    });
  });

  it('создаёт токен (хранит только sha256), принимает внешний баг с видео и привязывает файлы к задаче Входящих', SLOW, async () => {
    const { acc, viewer } = await staffContext();
    await runWithAccount(acc, async () => {
      const rls = await bypassQuery(
        `SELECT relname FROM pg_class WHERE relname IN ('bug_capture_tokens', 'bug_capture_admissions')
           AND relrowsecurity AND relforcerowsecurity`,
      );
      expect(rls.rowCount).toBe(2);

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
      }, STAGE)).rejects.toMatchObject({ status: 400 });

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
      }, STAGE);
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
      const stale = { description: 'QA revoked ' + item.id, createIntakeTask: true, diagnostics: {} };
      await expect(ingestExternalBugCapture(auth!, stale, STAGE)).rejects.toMatchObject({ status: 401 });
      expect((await pool.query('SELECT id FROM records WHERE title = $1', [stale.description])).rowCount).toBe(0);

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
