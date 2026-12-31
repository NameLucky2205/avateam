import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool, runWithAccount } from '../src/db.js';
import { buildAnonymizedExport, setExportOptIn } from '../src/ai/anonymized-export.js';

const SLOW = { timeout: 30000 };
let acc = 1;
let userId = 1;
let orgRecordId = 0;

beforeAll(async () => {
  acc = Number((await pool.query('SELECT id FROM accounts ORDER BY id LIMIT 1')).rows[0].id);
  userId = Number((await pool.query('SELECT id FROM users WHERE account_id = $1 ORDER BY id LIMIT 1', [acc])).rows[0].id);
  const orgType = (await pool.query("SELECT id FROM object_types WHERE key = 'counterparty' LIMIT 1")).rows[0];
  if (orgType) {
    orgRecordId = Number((await pool.query(
      "INSERT INTO records (account_id, object_type_id, title, author_id, data) VALUES ($1,$2,$3,$4,'{}'::jsonb) RETURNING id",
      [acc, orgType.id, 'ООО Ромашка Тест 791', userId],
    )).rows[0].id);
  }
});

afterAll(async () => {
  await pool.query("DELETE FROM account_settings WHERE account_id = $1 AND key = 'ai.export_opt_in'", [acc]);
  await pool.query("DELETE FROM ai_traces WHERE prompt LIKE 'QA-TEST export%'");
  if (orgRecordId) await pool.query('DELETE FROM records WHERE id = $1', [orgRecordId]);
});

describe('обезличенная выгрузка (#791)', () => {
  it('без opt-in выгрузка пуста', SLOW, async () => {
    await runWithAccount(acc, async () => {
      await setExportOptIn(false);
      const out = await buildAnonymizedExport();
      expect(out.enabled).toBe(false);
      expect(out.jsonl).toBe('');
      expect(out.lines).toBe(0);
    });
  });

  it('при opt-in маскирует почту, телефон, ИНН, ФИО, организацию, адрес, ключи и исключает записи про доступы и пароли', SLOW, async () => {
    await runWithAccount(acc, async () => {
      const person = (await pool.query('SELECT name, surname FROM users WHERE id = $1', [userId])).rows[0];
      const fio = [person.name, person.surname].filter(Boolean).join(' ');
      await pool.query(
        "INSERT INTO ai_traces (account_id, user_id, prompt, answer, history, tool_trace, proposals) VALUES ($1,$2,$3,$4,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb)",
        [
          acc,
          userId,
          'QA-TEST export ' + fio + ' ООО Ромашка Тест 791 client@example.com +7 (999) 123-45-67 ИНН 7707083893 ул. Ленина 12 запись #1042',
          'ответ с токеном sk-exportkey9911 и повторно #1042',
        ],
      );
      await pool.query(
        "INSERT INTO ai_traces (account_id, user_id, prompt, answer, history, tool_trace, proposals) VALUES ($1,$2,$3,$4,'[]'::jsonb,'[]'::jsonb,'[]'::jsonb)",
        [
          acc,
          userId,
          'QA-TEST export-secret покажи пароли и доступы к серверу',
          'отказ',
        ],
      );
      await setExportOptIn(true);
      const out = await buildAnonymizedExport();
      expect(out.enabled).toBe(true);
      expect(out.lines).toBeGreaterThan(0);

      const parsed = out.jsonl.trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
      // Запись про пароли и доступы исключена целиком
      expect(parsed.some((x) => JSON.stringify(x).includes('export-secret'))).toBe(false);

      const line = parsed.find((x) => JSON.stringify(x).includes('QA-TEST export'));
      expect(line).toBeTruthy();
      for (const key of ['id', 'split', 'category', 'origin', 'sources', 'messages', 'tools', 'provider', 'model', 'tool_trace', 'proposal', 'feedback', 'latency_ms', 'usage']) {
        expect(line).toHaveProperty(key);
      }
      const blob = JSON.stringify(line);
      expect(blob).not.toContain('client@example.com');
      expect(blob).not.toContain('+7 (999) 123-45-67');
      expect(blob).not.toContain('7707083893');
      expect(blob).not.toContain('sk-exportkey9911');
      expect(blob).not.toContain('ООО Ромашка Тест 791');
      expect(blob).not.toContain('ул. Ленина 12');
      if (fio.length >= 3) expect(blob).not.toContain(fio);
      expect(blob).not.toContain('#1042');
      // Устойчивый псевдоним для #1042 в вопросе и ответе совпадает, а повторная выгрузка использует новую соль
      const matches = blob.match(/#rec_[0-9a-f]{10}/g) ?? [];
      expect(matches.length).toBe(2);
      expect(matches[0]).toBe(matches[1]);

      const second = await buildAnonymizedExport();
      const secondLine = second.jsonl.trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)
        .find((x) => JSON.stringify(x).includes('QA-TEST export'));
      const secondMatches = JSON.stringify(secondLine).match(/#rec_[0-9a-f]{10}/g) ?? [];
      expect(secondMatches.length).toBe(2);
      expect(secondMatches[0]).not.toBe(matches[0]);
    });
  });
});
