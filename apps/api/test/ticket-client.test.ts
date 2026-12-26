import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { pool, tx } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { ingestInbound } from '../src/channels/inbound.js';
import { resolveSla } from '../src/channels/helpdesk.js';
import { createRecord, getRecord, searchRecordsByFilter, setStatus, updateRecord } from '../src/records.js';
import { getSlaSettings, saveSlaSettings } from '../src/helpdesk/sla.js';
import { testActorId } from './task-fixture.js';

/**
 * Клиент обращения (0131): человек и организация раздельно, телефон — по ключу.
 */
const SLOW = { timeout: 60000 };
const RUN = Date.now();
const MARK = `it-client-${RUN}`;
const created: number[] = [];

let actor = 0;
let acc = 0;

async function record(input: Parameters<typeof createRecord>[0]): Promise<number> {
  const id = Number((await createRecord(input, actor)).id);
  created.push(id);
  return id;
}

async function ticket(id: number): Promise<{ contact_id: number | null; counterparty_id: number | null; data: Record<string, unknown> }> {
  return (await pool.query('SELECT contact_id, counterparty_id, data FROM records WHERE id = $1', [id])).rows[0];
}

beforeAll(async () => {
  actor = await testActorId();
  acc = await accountId();
});

afterAll(async () => {
  const tickets = (await pool.query(
    `SELECT id FROM records WHERE contact_id = ANY($1::bigint[]) OR data->>'externalId' LIKE $2`, [created, `${MARK}%`]
  )).rows.map((r) => r.id);
  const autoContacts = tickets.length ? (await pool.query(
    'SELECT DISTINCT contact_id AS id FROM records WHERE id = ANY($1::bigint[]) AND contact_id IS NOT NULL', [tickets]
  )).rows.map((r) => r.id).filter((id) => !created.includes(Number(id))) : [];
  if (tickets.length) await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [tickets]);
  if (autoContacts.length) await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [autoContacts]);
  await pool.query('UPDATE records SET counterparty_id = NULL WHERE id = ANY($1::bigint[])', [created]);
  await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [created]);
}, 60000);

describe('Клиент обращения (живая база)', () => {
  it('номер в другом формате находит ту же карточку: «8 (914) …» = «+7914…»', SLOW, async () => {
    const person = await record({ objectTypeKey: 'contact', title: `${MARK} Пётр`, data: { phone: `8 (914) 555-${String(RUN).slice(-2)}-34` } });
    const phone = `+7914555${String(RUN).slice(-2)}34`;
    const res = await ingestInbound({ channel: 'whatsapp', externalId: `${MARK}-wa`, from: { phone }, text: 'Привет' });
    expect(res.contactId).toBe(person);
    expect((await ticket(res.recordId)).contact_id).toBe(person);
  });

  it('почта — без учёта регистра и пробелов', SLOW, async () => {
    const person = await record({ objectTypeKey: 'contact', title: `${MARK} Анна`, data: { email: ` Anna-${RUN}@Clinic.TEST ` } });
    const res = await ingestInbound({ channel: 'email', externalId: `${MARK}-mail`, from: { email: `anna-${RUN}@clinic.test` }, text: 'Вопрос' });
    expect(res.contactId).toBe(person);
  });

  it('организация у человека переходит в его открытые обращения, переписка при этом не рвётся', SLOW, async () => {
    const person = await record({ objectTypeKey: 'contact', title: `${MARK} Олег`, data: { email: `oleg-${RUN}@clinic.test` } });
    const org = await record({ objectTypeKey: 'counterparty', title: `${MARK} ООО «Клиника»`, data: {} });
    const first = await ingestInbound({ channel: 'email', externalId: `${MARK}-o1`, from: { email: `oleg-${RUN}@clinic.test` }, text: 'Раз' });
    expect(await ticket(first.recordId)).toMatchObject({ contact_id: person, counterparty_id: null, data: { needsCompany: true } });

    await updateRecord(person, { counterpartyId: org }, actor);
    expect(await ticket(first.recordId)).toMatchObject({
      contact_id: person, counterparty_id: org, data: { slaLevel: 'Стандартный', needsCompany: false },
    });

    const again = await ingestInbound({ channel: 'email', externalId: `${MARK}-o2`, from: { email: `oleg-${RUN}@clinic.test` }, text: 'Два' });
    expect(again.recordId).toBe(first.recordId);
  });

  it('организацию указали в обращении — она записывается и человеку без организации', SLOW, async () => {
    const person = await record({ objectTypeKey: 'contact', title: `${MARK} Мария`, data: { email: `maria-${RUN}@clinic.test` } });
    const org = await record({ objectTypeKey: 'counterparty', title: `${MARK} ИП Мария`, data: {} });
    const t = await ingestInbound({ channel: 'email', externalId: `${MARK}-m1`, from: { email: `maria-${RUN}@clinic.test` }, text: 'Помогите' });
    await updateRecord(t.recordId, { counterpartyId: org }, actor);
    const human = (await pool.query('SELECT counterparty_id FROM records WHERE id = $1', [person])).rows[0];
    expect(Number(human.counterparty_id)).toBe(org);
    expect((await ticket(t.recordId)).data).toMatchObject({ needsCompany: false });
  });

  it('уровень SLA: завершённый договор не даёт «Приоритетного», действующий — даёт', SLOW, async () => {
    const person = await record({ objectTypeKey: 'contact', title: `${MARK} Игорь`, data: {} });
    const org = await record({ objectTypeKey: 'counterparty', title: `${MARK} АО «Сеть»`, data: {} });
    await updateRecord(person, { counterpartyId: org }, actor);
    const contract = await record({ objectTypeKey: 'contract', title: `${MARK} договор`, counterpartyId: org, data: {} });
    await setStatus(contract, 'active', actor);
    await setStatus(contract, 'finished', actor);
    expect((await tx((c) => resolveSla(c, acc, person))).level).toBe('Стандартный');
    await setStatus(contract, 'active', actor);
    expect((await tx((c) => resolveSla(c, acc, person))).level).toBe('Приоритетный');
  });

  it('черновик, истёкший и будущий договор не повышают SLA, действующий личный договор повышает', SLOW, async () => {
    const person = await record({ objectTypeKey: 'contact', title: MARK + ' Клиент', data: {} });
    const contract = await record({ objectTypeKey: 'contract', title: MARK + ' Личный', counterpartyId: person, data: {} });
    const resolve = () => tx(client => resolveSla(client, acc, person));
    await setStatus(contract, 'draft', actor);
    expect((await resolve()).level).toBe('Базовый');
    await setStatus(contract, 'active', actor);
    const setDates = (data: Record<string, string>) => pool.query('UPDATE records SET data=$2 WHERE id=$1', [contract, data]);
    await setDates({ end: '2024-01-01' });
    expect((await resolve()).level).toBe('Базовый');
    await setDates({ start: '2099-01-01' });
    expect((await resolve()).level).toBe('Базовый');
    await setDates({ start: '2020-01-01', end: '2099-01-01' });
    expect(await resolve()).toMatchObject({ level: 'Приоритетный', needsCompany: true });
  });

  it('ошибка в графике отклоняется без сброса существующей политики', SLOW, async () => {
    const saved = await getSlaSettings(pool, acc);
    await expect(saveSlaSettings(acc, { schedule: { days: [], from: '22:00', to: '06:00', timeZone: 'Asi/Yakutsk' }, levels: {} }))
      .rejects.toMatchObject({ status: 400 });
    expect(await getSlaSettings(pool, acc)).toEqual(saved);
  });

  it('SLA по уровню клиента: свой лимит уровня вместо лимита статуса', SLOW, async () => {
    const saved = await getSlaSettings(pool, acc);
    await saveSlaSettings(acc, { levels: { Базовый: { new: 5 } } });
    try {
      const res = await ingestInbound({ channel: 'email', externalId: `${MARK}-sla`, from: { email: `sla-${RUN}@clinic.test` }, text: 'Срочно' });
      const row = (await pool.query('SELECT created_at, sla_deadline_at, data FROM records WHERE id = $1', [res.recordId])).rows[0];
      expect(row.data.slaLevel).toBe('Базовый');
      const minutes = (new Date(row.sla_deadline_at).getTime() - new Date(row.created_at).getTime()) / 60000;
      expect(minutes).toBeGreaterThan(4);
      expect(minutes).toBeLessThan(6);
    } finally {
      await saveSlaSettings(acc, saved);
    }
  });
  it('«клиент ждёт ответа»: входящее без ответа — да, после ответа оператора — нет', SLOW, async () => {
    const res = await ingestInbound({ channel: 'email', externalId: `${MARK}-wait`, from: { email: `wait-${RUN}@clinic.test` }, text: 'Ау' });
    const admin = { userId: actor, role: 'admin' } as const;
    const waiting = async () => (await searchRecordsByFilter(admin, {
      objectTypeKey: 'ticket', limit: 200,
      filter: { logic: 'AND', items: [{ field: 'id', op: 'eq', value: res.recordId }, { field: 'clientWaiting', op: 'not_null' }] },
    } as Parameters<typeof searchRecordsByFilter>[1])).meta.total;

    expect((await getRecord(res.recordId))?.clientWaitingSince).toBeTruthy();
    expect(await waiting()).toBe(1);

    await pool.query(
      `INSERT INTO record_actions (record_id, author_id, type, direction, channel, text, payload)
       VALUES ($1, $2, 'message', 'out', 'email', 'Отвечаем', '{}'::jsonb)`, [res.recordId, actor]
    );
    expect((await getRecord(res.recordId))?.clientWaitingSince).toBeNull();
    expect(await waiting()).toBe(0);
  });
  it('тег [#номер] продолжает обращение только того же клиента (аудит 16.10.2026)', SLOW, async () => {
    const own = await ingestInbound({ channel: 'email', externalId: `${MARK}-tag1`, from: { email: `owner-${RUN}@clinic.test` }, text: 'Проблема' });
    const stranger = await ingestInbound({ channel: 'email', externalId: `${MARK}-tag2`, from: { email: `stranger-${RUN}@evil.test` },
      text: 'Подставное', threadRecordId: own.recordId });
    expect(stranger.recordId).not.toBe(own.recordId);
    const again = await ingestInbound({ channel: 'email', externalId: `${MARK}-tag3`, from: { email: `owner-${RUN}@clinic.test` },
      text: 'Дополнение', threadRecordId: own.recordId });
    expect(again.recordId).toBe(own.recordId);
  });
});
