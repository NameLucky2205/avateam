import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import {
  createRecord, getRecord, listRecordActionsBefore, recordHistory, searchRecordsByFilter,
  updateRecord, type Viewer,
} from '../src/records.js';
import { runReport as runReportInAccount, type ReportConfig } from '../src/reports.js';
import { searchRecords } from '../src/search.js';
import { exportRecordsCsv, parseCsv } from '../src/import-export.js';
import { setFieldPermissions, hiddenFieldKeys } from '../src/permissions.js';
import { testActorId } from './task-fixture.js';
import { withTestAccount } from './account-context.js';

const runReport = withTestAccount(runReportInAccount);

/**
 * Утечки мимо «Прав на поля» — жучки QA №235, №236, №237 от 19.10.2026.
 *
 * Роль «Участник», у поля «Интерес» (interest) снят «Просмотр». Значение не
 * должно доходить до участника ни лентой «было → стало», ни историей, ни
 * отчётом, ни фильтром, ни поиском; записать поле он тоже не может.
 */
const SLOW = { timeout: 60000 };
const STAMP = Date.now();
const MARK = `FPLEAK-${STAMP}`;
const TYPE_KEY = `fpleak_${STAMP}`;
const OLD_VALUE = `QAHIDDENVAL777${STAMP}`;
const NEW_VALUE = `QAHIDDENVAL888${STAMP}`;

let acc: number;
let ownerId: number;
let member: Viewer;
let owner: Viewer;
let typeId: number;
let setId: number;
let recordId: number;

/** Пойманная ошибка промиса (или undefined). */
async function caught(p: Promise<unknown>): Promise<{ status?: number } | undefined> {
  try { await p; return undefined; } catch (e) { return e as { status?: number }; }
}

beforeAll(async () => {
  acc = await accountId();
  ownerId = await testActorId();
  owner = { userId: ownerId, role: 'owner', isStaff: true };
  const memberId = Number((await pool.query(
    `INSERT INTO users (account_id, login, name, role, kind) VALUES ($1, $2, 'Участник', 'member', 'staff') RETURNING id`,
    [acc, `${MARK}-member`],
  )).rows[0].id);
  member = { userId: memberId, role: 'member', isStaff: true };

  setId = (await pool.query(
    'INSERT INTO status_sets (account_id, name) VALUES ($1, $2) RETURNING id', [acc, `${MARK}-набор`],
  )).rows[0].id;
  await pool.query(
    `INSERT INTO statuses (status_set_id, key, name, active, position, is_initial) VALUES ($1, 'new', 'Новая', true, 1, true)`,
    [setId],
  );
  typeId = (await pool.query(
    `INSERT INTO object_types (account_id, key, name, base, status_set_id) VALUES ($1, $2, $3, 'project', $4) RETURNING id`,
    [acc, TYPE_KEY, `${MARK}-сделка`, setId],
  )).rows[0].id;
  await pool.query(
    `INSERT INTO fields (account_id, object_type_id, key, name, type, options, position) VALUES
       ($1, $2, 'interest', 'Интерес', 'text', '{}'::jsonb, 1),
       ($1, $2, 'amount', 'Сумма', 'text', '{}'::jsonb, 2),
       ($1, $2, 'note', 'Заметка', 'text', '{}'::jsonb, 3)`,
    [acc, typeId],
  );
  await pool.query(
    `INSERT INTO field_permissions (account_id, object_type_id, field_key, role, can_view, can_edit)
     VALUES ($1, $2, 'interest', 'member', false, false)`,
    [acc, typeId],
  );

  // Запись видна участнику (он постановщик); правит её владелец.
  recordId = Number((await pool.query(
    `INSERT INTO records (account_id, object_type_id, author_id, title, data)
     VALUES ($1, $2, $3, $4, $5::jsonb) RETURNING id`,
    [acc, typeId, memberId, `${MARK} сделка`, JSON.stringify({ interest: OLD_VALUE, amount: '100' })],
  )).rows[0].id);
  await updateRecord(recordId, { data: { interest: NEW_VALUE } }, ownerId); // только скрытое
  await updateRecord(recordId, { data: { interest: OLD_VALUE, amount: '200' } }, ownerId); // смешанное
  await updateRecord(recordId, { data: { interest: NEW_VALUE } }, ownerId);
}, SLOW.timeout);

afterAll(async () => {
  if (!typeId) return;
  await pool.query('DELETE FROM records WHERE object_type_id = $1', [typeId]);
  await pool.query('DELETE FROM field_permissions WHERE object_type_id = $1', [typeId]);
  await pool.query('DELETE FROM fields WHERE object_type_id = $1', [typeId]);
  await pool.query('DELETE FROM object_types WHERE id = $1', [typeId]);
  await pool.query('DELETE FROM statuses WHERE status_set_id = $1', [setId]);
  await pool.query('DELETE FROM status_sets WHERE id = $1', [setId]);
  // Тестовую учётку участника не удаляем: на неё ссылаются события и очередь
  // отправки (domain_events → outbox); в тестовой базе она ничему не мешает.
}, SLOW.timeout);

describe('№235: лента и история изменений не раскрывают скрытое поле', () => {
  it('карточка участника: ни ключа в data, ни значений в ленте; счётчик ленты по тому же правилу', SLOW, async () => {
    const rec = await getRecord(recordId, member);
    expect(rec).not.toBeNull();
    expect(rec.data).not.toHaveProperty('interest');
    expect(rec.data.amount).toBe('200');
    const feed = JSON.stringify(rec.actions);
    expect(feed).not.toContain('QAHIDDENVAL');
    expect(feed).not.toContain('"interest"');
    // Смешанная правка осталась — с одной лишь суммой.
    const changes = rec.actions.filter((a: { type: string }) => a.type === 'field_change')
      .flatMap((a: { payload: { changes: { key: string }[] } }) => a.payload.changes.map((c) => c.key));
    expect(changes).toEqual(['amount']);
    expect(rec.actionsMeta.total).toBe(rec.actions.length);
  });

  it('владелец видит всё как было', SLOW, async () => {
    const rec = await getRecord(recordId, owner);
    expect(rec.data.interest).toBe(NEW_VALUE);
    expect(JSON.stringify(rec.actions)).toContain(OLD_VALUE);
  });

  it('догрузка ленты и «История изменений» без скрытого поля', SLOW, async () => {
    const page = await listRecordActionsBefore(recordId, Number.MAX_SAFE_INTEGER, 50, member);
    expect(JSON.stringify(page.actions)).not.toContain('QAHIDDENVAL');
    const history = await recordHistory(recordId, member);
    expect(JSON.stringify(history)).not.toContain('QAHIDDENVAL');
    expect(history.filter((h) => h.kind === 'field')).toHaveLength(1);
    expect(JSON.stringify(await recordHistory(recordId, owner))).toContain(NEW_VALUE);
  });
});

describe('№236: отчёт, фильтр и поиск не берут скрытое поле', () => {
  const cfg = (over: Partial<ReportConfig>): ReportConfig => ({
    objectTypeKey: TYPE_KEY, dimension: { kind: 'status' }, metric: { kind: 'count' }, chartType: 'bar', ...over,
  });

  it('измерение, второе измерение, метрика и фильтр по скрытому полю — 403', SLOW, async () => {
    expect((await caught(runReport(cfg({ dimension: { kind: 'field', fieldKey: 'interest' } }), member)))?.status).toBe(403);
    expect((await caught(runReport(cfg({ dimension2: { kind: 'field', fieldKey: 'interest' } }), member)))?.status).toBe(403);
    expect((await caught(runReport(cfg({ metric: { kind: 'sum', fieldKey: 'interest' } }), member)))?.status).toBe(403);
    expect((await caught(runReport(cfg({
      filter: { logic: 'AND', items: [{ field: 'data.interest', op: 'eq', value: NEW_VALUE }] },
    }), member)))?.status).toBe(403);
  });

  it('отчёт по всем типам с разрезом по скрытому полю — тоже 403', SLOW, async () => {
    expect((await caught(runReport(cfg({ objectTypeKey: null, dimension: { kind: 'field', fieldKey: 'interest' } }), member)))?.status)
      .toBe(403);
  });

  it('владелец строит тот же отчёт, видимое поле участнику доступно', SLOW, async () => {
    const res = await runReport(cfg({ dimension: { kind: 'field', fieldKey: 'interest' } }), owner);
    expect(res.rows.map((r) => r.label)).toContain(NEW_VALUE);
    const visible = await runReport(cfg({ dimension: { kind: 'field', fieldKey: 'amount' } }), member);
    expect(JSON.stringify(visible)).not.toContain('QAHIDDENVAL');
  });

  it('фильтр списка по скрытому полю — 403, сортировка по нему не применяется', SLOW, async () => {
    const filter = { logic: 'AND', items: [{ field: 'data.interest', op: 'eq', value: NEW_VALUE }] };
    expect((await caught(searchRecordsByFilter(member, { objectTypeKey: TYPE_KEY, filter })))?.status).toBe(403);
    const sorted = await searchRecordsByFilter(member, { objectTypeKey: TYPE_KEY, sort: [{ field: 'data.interest', dir: 'asc' }] });
    expect(sorted.data.map((r) => r.id)).toContain(recordId);
    expect(JSON.stringify(sorted.data)).not.toContain('QAHIDDENVAL');
  });

  it('⌘K-поиск не находит запись по значению скрытого поля', SLOW, async () => {
    const forMember = await searchRecords(NEW_VALUE, member);
    expect(forMember.data.map((h) => h.id)).not.toContain(recordId);
    const forOwner = await searchRecords(NEW_VALUE, owner);
    expect(forOwner.data.map((h) => h.id)).toContain(recordId);
  });

  it('выгрузка CSV участнику — без колонки скрытого поля', SLOW, async () => {
    const { csv } = await exportRecordsCsv(TYPE_KEY, member);
    const [header] = parseCsv(csv);
    expect(header).not.toContain('Интерес');
    expect(csv).not.toContain('QAHIDDENVAL');
  });
});

describe('№237: скрытое поле нельзя записать, «Ред.» без «Просмотр» не бывает', () => {
  it('правка скрытого поля участником — 403, значение не меняется', SLOW, async () => {
    const err = await caught(updateRecord(recordId, { data: { interest: 'перезаписал' } }, member.userId));
    expect(err?.status).toBe(403);
    const row = (await pool.query('SELECT data FROM records WHERE id = $1', [recordId])).rows[0];
    expect(row.data.interest).toBe(NEW_VALUE);
  });

  it('создание с заполненным скрытым полем — 403', SLOW, async () => {
    const err = await caught(createRecord(
      { objectTypeKey: TYPE_KEY, title: `${MARK} новая`, data: { interest: 'X' }, assigneeIds: [] }, member.userId,
    ));
    expect(err?.status).toBe(403);
  });

  it('правка видимого поля участником работает, ответ без скрытого поля', SLOW, async () => {
    const rec = await updateRecord(recordId, { data: { amount: '300' } }, member.userId);
    expect(rec.data.amount).toBe('300');
    expect(rec.data).not.toHaveProperty('interest');
    expect(JSON.stringify(rec.actions)).not.toContain('QAHIDDENVAL');
  });

  it('сохранение «Просмотр выкл / Ред. вкл» нормализуется в «оба выкл»', SLOW, async () => {
    const saved = await setFieldPermissions(TYPE_KEY, [{ fieldKey: 'note', role: 'member', canView: false, canEdit: true }]);
    expect(saved.find((p) => p.fieldKey === 'note' && p.role === 'member')).toMatchObject({ canView: false, canEdit: false });
    const row = (await pool.query(
      `SELECT can_edit FROM field_permissions WHERE object_type_id = $1 AND field_key = 'note' AND role = 'member'`, [typeId],
    )).rows[0];
    expect(row.can_edit).toBe(false);
    expect([...(await hiddenFieldKeys(typeId, 'member'))].sort()).toEqual(['interest', 'note']);
  });

  it('база не принимает «Просмотр выкл / Ред. вкл» мимо приложения (миграция 0194)', SLOW, async () => {
    const err = await caught(pool.query(
      `UPDATE field_permissions SET can_edit = true WHERE object_type_id = $1 AND field_key = 'note' AND role = 'member'`, [typeId],
    ));
    expect(err).toBeDefined();
  });
});
