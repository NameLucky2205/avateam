import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../db.js';

vi.mock('../db.js', () => ({ pool: { query: vi.fn() }, tx: vi.fn() }));
vi.mock('../metamodel.js', () => ({ accountId: async () => 1 }));
vi.mock('../primary-account.js', () => ({ primaryAccountId: async () => 1 }));
vi.mock('../files/storage.js', () => ({ putFile: vi.fn() }));
vi.mock('../files/gc.js', () => ({ dropUnreferenced: vi.fn() }));
vi.mock('../dev/project-access.js', () => ({ readScopeOf: async () => ({}) }));
vi.mock('../records.js', () => ({ recordReadScopeSql: () => 'AND TRUE' }));
vi.mock('./rostelecom.js', () => ({ rostelecomConfig: () => null }));

const { createCallRecordings, callRecordingFor, callRecordingRetentionDays, purgeExpiredCallRecordings } = await import('./call-recordings.js');
const { MAX_RECORDING_ATTEMPTS } = await import('./call-recording-rules.js');

interface Row { id: number; actionId: number; domain: string; sessionId: string; status: string; attempts: number;
  nextAttemptAt: string | null; storageKey: string | null; lastError: string | null }
const config = { clientId: 'id', signingKey: 'key', domain: 'pbx.example' };
const MP3 = Buffer.from([0x49, 0x44, 0x33, 4, 0, 0, 0, 0]);

function world(opts: { retentionDays?: () => number } = {}) {
  const state = {
    now: new Date('2026-11-23T10:00:00.000Z'),
    rows: [] as Array<Row & { expiresAt?: string | null; createdAt?: string | null }>,
    mirrors: [] as string[],
    expiredMirrors: 0,
    storeSqls: [] as Array<{ sql: string; params: unknown[] }>,
    missingCalls: [] as Array<{ sql: string; params: unknown[] }>,
    action: { id: 7, recording: true } as { id: number; recording: boolean; recordingStatus?: string | null; createdAt?: string | null } | null,
  };
  const db: Db = { query: (async (sql: string, params: unknown[] = []) => {
    if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
    if (sql.includes('INSERT INTO phone_call_recordings')) {
      if (state.rows.some((r) => r.sessionId === params[3])) return { rows: [] };
      const row: Row & { expiresAt?: string | null; createdAt?: string | null } = {
        id: state.rows.length + 1, actionId: Number(params[1]), domain: String(params[2]), sessionId: String(params[3]),
        status: 'pending', attempts: 0, nextAttemptAt: String(params[4]), storageKey: null, lastError: null,
        expiresAt: params[5] != null ? String(params[5]) : null,
        createdAt: state.now.toISOString(),
      };
      state.rows.push(row); return { rows: [{ id: row.id }] };
    }
    if (sql.includes("'{call,recordingAvailable}'")) {
      state.mirrors.push('expired');
      state.expiredMirrors += 1;
      return { rows: [] };
    }
    if (sql.includes("'{call,recording}'")) { state.mirrors.push(JSON.parse(String(params[2])).status); return { rows: [] }; }
    if (sql.includes('DELETE FROM phone_call_recordings WHERE id=$1')) {
      const idx = state.rows.findIndex((r) => r.id === params[0]);
      if (idx >= 0) state.rows.splice(idx, 1);
      return { rows: [] };
    }
    if (sql.includes("AND action_id=$2 AND status='failed'")) {
      const nowIso = params[2] ? String(params[2]) : null;
      return { rows: state.rows.filter((r) => r.actionId === params[1] && r.status === 'failed' && (!nowIso || !r.expiresAt || r.expiresAt > nowIso))
        .map((r) => ({ id: r.id, domain: r.domain, sessionId: r.sessionId })) };
    }
    if (sql.includes("SET status='pending', attempts=0")) {
      const nowIso = String(params[2]);
      const row = state.rows.find((r) => r.id === params[0] && r.status === 'failed' && (!r.expiresAt || r.expiresAt > nowIso));
      if (!row) return { rows: [] };
      row.status = 'pending'; row.attempts = 0; row.nextAttemptAt = nowIso; row.lastError = null;
      return { rows: [{ id: row.id }] };
    }
    if (sql.includes('SELECT status, expires_at')) {
      return {
        rows: state.rows
          .filter((r) => r.id === params[0])
          .map((r) => ({ status: r.status, expiresAt: r.expiresAt ?? null, createdAt: r.createdAt ?? null })),
      };
    }
    if (sql.includes("SET status='stored'")) {
      state.storeSqls.push({ sql, params });
      const row = state.rows.find((r) => r.id === params[0])!; row.status = 'stored'; row.attempts += 1; row.nextAttemptAt = null; row.storageKey = String(params[2]);
      if (row.expiresAt == null && row.createdAt != null) {
        const days = Number(params[7]);
        row.expiresAt = new Date(Date.parse(row.createdAt) + days * 86_400_000).toISOString();
      }
      return { rows: [] };
    }
    if (sql.includes('SET status=$3')) {
      const row = state.rows.find((r) => r.id === params[0])!; row.status = String(params[2]); row.attempts = Number(params[3]);
      row.nextAttemptAt = params[4] as string | null; row.lastError = String(params[5]); return { rows: [] };
    }
    if (sql.includes('NOT EXISTS (SELECT 1 FROM phone_call_recordings')) {
      state.missingCalls.push({ sql, params });
      return { rows: [] };
    }
    if (sql.includes('SET next_attempt_at=$3')) {
      const nowIso = String(params[1]);
      const due = state.rows.filter((r) => r.status === 'pending' && r.nextAttemptAt! <= nowIso && (!r.expiresAt || r.expiresAt > nowIso));
      for (const r of due) r.nextAttemptAt = String(params[2]);
      return { rows: due.map((r) => ({ id: r.id, actionId: r.actionId, domain: r.domain, sessionId: r.sessionId, attempts: r.attempts })) };
    }
    if (sql.includes('FROM record_actions a JOIN records r')) return { rows: state.action ? [state.action] : [] };
    throw new Error(`Неожиданный запрос: ${sql.slice(0, 60)}`);
  }) as Db['query'] };
  const getRecord = vi.fn(async () => 'https://api.cloudpbx.rt.ru/records/1');
  const download = vi.fn(async () => MP3);
  const discard = vi.fn(async () => 1);
  const store = vi.fn(async (content: Buffer) => ({ storageKey: 'ab/cd/hash', sha256: 'hash', size: content.length }));
  const service = createCallRecordings({ config: () => config, accountId: async () => 1, primaryAccountId: async () => 1, db,
    transaction: (fn) => fn(db), createClient: () => ({ getRecord }), download, store, discard,
    ...(opts.retentionDays ? { retentionDays: opts.retentionDays } : {}), now: () => state.now });
  return { state, service, getRecord, download, store, discard };
}

describe('скачивание записи разговора', () => {
  let w: ReturnType<typeof world>;
  beforeEach(() => { w = world(); });

  it('после звонка с записью файл попадает в хранилище, а лента узнаёт об этом', async () => {
    expect(await w.service.schedule('pbx.example', 's1')).toBe(true);
    expect(w.state.rows).toMatchObject([{ status: 'stored', storageKey: 'ab/cd/hash', attempts: 1, nextAttemptAt: null }]);
    expect(w.state.mirrors).toEqual(['pending', 'stored']);
  });

  it('повторная доставка события не создаёт второй файл и не тратит запрос к АТС', async () => {
    await w.service.schedule('pbx.example', 's1');
    expect(await w.service.schedule('pbx.example', 's1')).toBe(false);
    expect(w.state.rows).toHaveLength(1);
    expect(w.getRecord).toHaveBeenCalledTimes(1);
    expect(w.store).toHaveBeenCalledTimes(1);
  });

  it('звонок без записи в очередь не попадает', async () => {
    w.state.action = { id: 7, recording: false };
    expect(await w.service.schedule('pbx.example', 's1')).toBe(false);
    expect(w.state.rows).toHaveLength(0);
    expect(w.getRecord).not.toHaveBeenCalled();
  });

  it('чужой домен АТС и ненастроенная интеграция ничего не делают', async () => {
    expect(await w.service.schedule('other.example', 's1')).toBe(false);
    expect(w.state.rows).toHaveLength(0);
  });

  it('сбой сети откладывает попытку; фоновый прогон повторяет её не раньше срока', async () => {
    w.download.mockRejectedValueOnce(new Error('обрыв https://api.cloudpbx.rt.ru/records/secret'));
    await w.service.schedule('pbx.example', 's1');
    expect(w.state.rows[0]).toMatchObject({ status: 'pending', attempts: 1 });
    expect(w.state.rows[0]!.lastError).not.toContain('secret');
    expect(await w.service.processDue()).toBe(0);
    w.state.now = new Date(w.state.now.getTime() + 2 * 60_000);
    expect(await w.service.processDue()).toBe(1);
    expect(w.state.rows[0]).toMatchObject({ status: 'stored' });
    expect(w.state.mirrors).toEqual(['pending', 'stored']);
  });

  it('страница ошибки вместо аудио в хранилище не попадает', async () => {
    w.download.mockResolvedValueOnce(Buffer.from('<html>403</html>'));
    await w.service.schedule('pbx.example', 's1');
    expect(w.state.rows[0]).toMatchObject({ status: 'pending', attempts: 1 });
    expect(w.store).not.toHaveBeenCalled();
  });

  it('звонки, закончившиеся разом, скачиваются по одному', async () => {
    let active = 0; let peak = 0;
    w.download.mockImplementation(async () => { active += 1; peak = Math.max(peak, active); await new Promise((r) => setTimeout(r, 5)); active -= 1; return MP3; });
    await Promise.all(['s1', 's2', 's3'].map((s) => w.service.schedule('pbx.example', s)));
    expect(peak).toBe(1);
    expect(w.state.rows.map((r) => r.status)).toEqual(['stored', 'stored', 'stored']);
  });

  it('файл, сохранённый для строки, которая его уже не ждёт, убирается из хранилища', async () => {
    w.download.mockImplementation(async () => { w.state.rows[0]!.status = 'failed'; return MP3; });
    await w.service.schedule('pbx.example', 's1');
    expect(w.discard).toHaveBeenCalledWith('ab/cd/hash');
    expect(w.state.rows[0]).toMatchObject({ status: 'failed', storageKey: null });
  });

  it('после предела попыток состояние — «не удалось», а не вечное ожидание', async () => {
    w.getRecord.mockRejectedValue(new Error('API РТК отклонил запрос'));
    await w.service.schedule('pbx.example', 's1');
    for (let i = 1; i < MAX_RECORDING_ATTEMPTS; i += 1) {
      w.state.now = new Date(w.state.now.getTime() + 24 * 3600_000);
      await w.service.processDue();
    }
    expect(w.state.rows[0]).toMatchObject({ status: 'failed', attempts: MAX_RECORDING_ATTEMPTS, nextAttemptAt: null });
    expect(w.state.mirrors.at(-1)).toBe('failed');
    w.state.now = new Date(w.state.now.getTime() + 24 * 3600_000);
    expect(await w.service.processDue()).toBe(0);
  });
});

describe('ручной повтор записи', () => {
  async function failed(): Promise<ReturnType<typeof world>> {
    const w = world();
    w.getRecord.mockRejectedValue(new Error('API РТК отклонил запрос'));
    await w.service.schedule('pbx.example', 's1');
    for (let i = 1; i < MAX_RECORDING_ATTEMPTS; i += 1) { w.state.now = new Date(w.state.now.getTime() + 24 * 3600_000); await w.service.processDue(); }
    expect(w.state.rows[0]!.status).toBe('failed');
    return w;
  }

  it('запись «не удалось получить» возвращается в очередь и скачивается, если в АТС она появилась', async () => {
    const w = await failed();
    w.getRecord.mockResolvedValue('https://api.cloudpbx.rt.ru/records/1');
    expect(await w.service.retry(7)).toBe(true);
    // Повтор только ставит в очередь и отвечает сразу; скачивает прогон.
    expect(w.state.rows[0]).toMatchObject({ status: 'pending', attempts: 0, lastError: null });
    await w.service.processDue();
    expect(w.state.rows[0]).toMatchObject({ status: 'stored', attempts: 1, lastError: null });
    expect(w.state.mirrors.slice(-2)).toEqual(['pending', 'stored']);
  });

  it('если АТС снова отказала, запись ждёт следующей попытки, а не сразу «не удалось»', async () => {
    const w = await failed();
    expect(await w.service.retry(7)).toBe(true);
    await w.service.processDue();
    expect(w.state.rows[0]).toMatchObject({ status: 'pending', attempts: 1 });
  });

  it('повторять нечего: записи нет, она получена или ещё ждёт', async () => {
    const w = world();
    expect(await w.service.retry(7)).toBe(false);
    await w.service.schedule('pbx.example', 's1');
    expect(w.state.rows[0]!.status).toBe('stored');
    const calls = w.getRecord.mock.calls.length;
    expect(await w.service.retry(7)).toBe(false);
    expect(w.getRecord.mock.calls.length).toBe(calls);
  });
});

describe('выдача файла записи', () => {
  const staff = { userId: 5, role: 'member', isStaff: true } as never;
  const db = (action: object | null, readable: boolean): Db => ({ query: (async (sql: string) =>
    sql.includes('LEFT JOIN phone_call_recordings') ? { rows: action ? [action] : [] } : { rows: readable ? [{ ok: 1 }] : [] }) as Db['query'] });
  const stored = { recordId: 3, status: 'stored', storageKey: 'ab/cd/hash', mimeType: 'audio/mpeg', size: 8 };

  it('сотруднику, который видит запись, отдаёт файл', async () => {
    expect(await callRecordingFor(staff, 7, db(stored, true))).toEqual({ kind: 'file', storageKey: 'ab/cd/hash', mimeType: 'audio/mpeg', size: 8 });
  });
  it('без доступа к записи файла нет', async () => {
    expect(await callRecordingFor(staff, 7, db(stored, false))).toEqual({ kind: 'forbidden' });
  });
  it('клиенту личного кабинета запись разговора не отдаётся', async () => {
    expect(await callRecordingFor({ userId: 9, role: 'member', isStaff: false } as never, 7, db(stored, true))).toEqual({ kind: 'forbidden' });
  });
  it('различает «не велась», «ещё не получена», «не удалось» и «удалена по сроку» (#498)', async () => {
    expect(await callRecordingFor(staff, 7, db({ recordId: 3, status: null }, true))).toEqual({ kind: 'unavailable', status: 'none' });
    expect(await callRecordingFor(staff, 7, db({ recordId: 3, status: 'pending' }, true))).toEqual({ kind: 'unavailable', status: 'pending' });
    expect(await callRecordingFor(staff, 7, db({ recordId: 3, status: 'failed' }, true))).toEqual({ kind: 'unavailable', status: 'failed' });
    expect(await callRecordingFor(staff, 7, db({ recordId: 3, status: null, mirroredStatus: 'expired' }, true))).toEqual({ kind: 'unavailable', status: 'expired' });
    expect(await callRecordingFor(staff, 7, db({ ...stored, expired: true }, true))).toEqual({ kind: 'unavailable', status: 'expired' });
  });
  it('несуществующий звонок — «не найдено»', async () => {
    expect(await callRecordingFor(staff, 7, db(null, true))).toEqual({ kind: 'missing' });
  });
});

describe('срок хранения и автоудаление записей разговоров (152-ФЗ, #299)', () => {
  it('callRecordingRetentionDays возвращает 180 по умолчанию и ограничивает значение диапазоном 1..3650', () => {
    expect(callRecordingRetentionDays(undefined)).toBe(180);
    expect(callRecordingRetentionDays('')).toBe(180);
    expect(callRecordingRetentionDays('   ')).toBe(180);
    expect(callRecordingRetentionDays('abc')).toBe(180);
    expect(callRecordingRetentionDays('90')).toBe(90);
    expect(callRecordingRetentionDays(' 30 ')).toBe(30);
    expect(callRecordingRetentionDays('0')).toBe(1);
    expect(callRecordingRetentionDays('-15')).toBe(1);
    expect(callRecordingRetentionDays('9999')).toBe(3650);
  });

  it('purgeExpiredCallRecordings удаляет просроченные строки с FOR UPDATE SKIP LOCKED, fallback для expires_at IS NULL и вызывает dropUnreferenced (#498, #718)', async () => {
    const query = vi.fn(async () => ({
      rows: [
        { id: 10, storageKey: 'aa/bb/rec-1' },
        { id: 11, storageKey: null },
        { id: 12, storageKey: 'cc/dd/rec-2' },
      ],
    }));
    const drop = vi.fn(async () => 2);
    const result = await purgeExpiredCallRecordings(50, { db: { query } as unknown as Db, drop, retentionDays: () => 30 });
    expect(result).toEqual({ deleted: 3, filesRemoved: 2 });
    const [sql, params] = query.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toContain('p.expires_at <= now()');
    expect(sql).toContain('p.expires_at IS NULL');
    expect(sql).toContain('make_interval(days => $2)');
    expect(sql).toContain('FOR UPDATE OF p SKIP LOCKED');
    expect(sql).toContain('UPDATE record_actions a');
    expect(sql).toContain('\'{"status":"expired"}\'::jsonb');
    expect(sql).toContain("'{call,recordingAvailable}'");
    expect(params).toEqual([50, 30]);
    expect(drop).toHaveBeenCalledWith(['aa/bb/rec-1', 'cc/dd/rec-2']);
  });

  it('purgeExpiredCallRecordings не вызывает dropUnreferenced, если просроченных записей нет', async () => {
    const query = vi.fn(async () => ({ rows: [] }));
    const drop = vi.fn(async () => 0);
    const result = await purgeExpiredCallRecordings(100, { db: { query } as unknown as Db, drop });
    expect(result).toEqual({ deleted: 0, filesRemoved: 0 });
    expect(drop).not.toHaveBeenCalled();
  });

  it('drain ограничивает окно поиска CALL_RECORDING_RETENTION_DAYS и исключает записи со статусом expired (#718)', async () => {
    const w = world({ retentionDays: () => 1 });
    await w.service.processDue();
    expect(w.state.missingCalls).toHaveLength(1);
    const call = w.state.missingCalls[0]!;
    expect(call.sql).toContain("COALESCE(a.payload->'call'->'recording'->>'status', '') <> 'expired'");
    expect(call.params[2]).toBe(new Date(w.state.now.getTime() - 1 * 86_400_000).toISOString());
  });

  it('schedule/enqueue не скачивает повторно удалённую по сроку или просроченную запись (#718)', async () => {
    const w = world({ retentionDays: () => 1 });
    w.state.action = { id: 7, recording: true, recordingStatus: 'expired', createdAt: w.state.now.toISOString() };
    expect(await w.service.schedule('pbx.example', 's1')).toBe(false);
    expect(w.state.rows).toHaveLength(0);
    expect(w.getRecord).not.toHaveBeenCalled();

    w.state.action = {
      id: 8,
      recording: true,
      recordingStatus: null,
      createdAt: new Date(w.state.now.getTime() - 2 * 86_400_000).toISOString(),
    };
    expect(await w.service.schedule('pbx.example', 's2')).toBe(false);
    expect(w.state.rows).toHaveLength(0);
    expect(w.getRecord).not.toHaveBeenCalled();
  });

  it('drain и retry пропускают записи с истёкшим expires_at (#718)', async () => {
    const w = world({ retentionDays: () => 1 });
    w.state.rows.push({
      id: 1,
      actionId: 7,
      domain: 'pbx.example',
      sessionId: 's-exp',
      status: 'pending',
      attempts: 1,
      nextAttemptAt: new Date(w.state.now.getTime() - 60_000).toISOString(),
      storageKey: null,
      lastError: null,
      expiresAt: new Date(w.state.now.getTime() - 1000).toISOString(),
    });
    expect(await w.service.processDue()).toBe(0);
    expect(w.getRecord).not.toHaveBeenCalled();

    w.state.rows[0]!.status = 'failed';
    expect(await w.service.retry(7)).toBe(false);
  });

  it('attempt отменяет сохранение, удаляет скачанный файл и помечает запись expired, если срок истёк во время скачивания (#718)', async () => {
    const w = world({ retentionDays: () => 1 });
    w.state.rows.push({
      id: 1,
      actionId: 7,
      domain: 'pbx.example',
      sessionId: 's-race',
      status: 'pending',
      attempts: 0,
      nextAttemptAt: new Date(w.state.now.getTime() - 1000).toISOString(),
      storageKey: null,
      lastError: null,
      expiresAt: new Date(w.state.now.getTime() + 5000).toISOString(),
      createdAt: new Date(w.state.now.getTime() - 86_395_000).toISOString(),
    });
    // Срок хранения истекает, пока файл качается из АТС.
    w.download.mockImplementationOnce(async () => {
      w.state.now = new Date(w.state.now.getTime() + 10_000);
      return MP3;
    });
    expect(await w.service.processDue()).toBe(1);
    expect(w.discard).toHaveBeenCalledWith('ab/cd/hash');
    expect(w.state.rows).toHaveLength(0);
    expect(w.state.expiredMirrors).toBe(1);
    expect(w.state.mirrors.at(-1)).toBe('expired');
  });

  it('attempt сохраняет исходный expires_at от создания звонка и не продлевает его на retentionDays при повторном скачивании (#718)', async () => {
    const w = world({ retentionDays: () => 30 });
    const callCreated = '2026-11-20T10:00:00.000Z';
    const expectedExpires = new Date(Date.parse(callCreated) + 30 * 86_400_000).toISOString();
    w.state.action = { id: 7, recording: true, createdAt: callCreated };
    w.download.mockRejectedValueOnce(new Error('временный сбой'));
    await w.service.schedule('pbx.example', 's-keep-exp');
    expect(w.state.rows[0]!.expiresAt).toBe(expectedExpires);

    // Через 5 дней повторное скачивание проходит, но expires_at не сдвигается вперёд.
    w.state.now = new Date(w.state.now.getTime() + 5 * 86_400_000);
    await w.service.processDue();
    expect(w.state.rows[0]!.status).toBe('stored');
    expect(w.state.rows[0]!.expiresAt).toBe(expectedExpires);
    expect(w.state.storeSqls[0]!.sql).toContain('COALESCE(expires_at, created_at + make_interval(days => $8))');
    expect(w.state.storeSqls[0]!.sql).not.toContain('expires_at=now()');
  });
});
