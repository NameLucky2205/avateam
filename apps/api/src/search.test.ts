import { afterAll, describe, it, expect } from 'vitest';
import { pool } from './db.js';
import { accountId } from './metamodel.js';
import { searchRecords } from './search.js';
import type { Viewer } from './records.js';

// TASK-71: tsvector+GIN вместо ILIKE (0107_fulltext_search) — живая БД, тот же
// подход, что в permissions.test.ts/records-rbac.test.ts: своя MARK-помеченная
// песочница, чистим в afterAll.
//
// Маркеры поиска — БЕЗ дефисов/пробелов: parser Postgres режет строки с
// разделителями на несколько лексем, а сплошной алфавитно-цифровой токен всегда
// остаётся одной лексемой — websearch_to_tsquery(term) находит его надёжно.
const RUN = Date.now();
const MARK = `SEARCHTEST${RUN}`;

const otIds: number[] = [];
const userIds: number[] = [];
const recordIds: number[] = [];

async function makeObjectType(): Promise<number> {
  const acc = await accountId();
  const id = (await pool.query(
    `INSERT INTO object_types (account_id, key, name, base) VALUES ($1,$2,'Search MARK','task') RETURNING id`,
    [acc, `${MARK}type${otIds.length}`]
  )).rows[0].id as number;
  otIds.push(id);
  return id;
}

async function makeUser(label: string): Promise<number> {
  const acc = await accountId();
  const id = (await pool.query(
    `INSERT INTO users (account_id, login, name) VALUES ($1,$2,$3) RETURNING id`,
    [acc, `${MARK}${label}`, label]
  )).rows[0].id as number;
  userIds.push(id);
  return id;
}

async function makeRecord(ot: number, title: string, authorId?: number | null): Promise<number> {
  const acc = await accountId();
  const id = (await pool.query(
    `INSERT INTO records (account_id, object_type_id, title, author_id) VALUES ($1,$2,$3,$4) RETURNING id`,
    [acc, ot, title, authorId ?? null]
  )).rows[0].id as number;
  recordIds.push(id);
  return id;
}

async function addAction(recordId: number, text: string): Promise<void> {
  await pool.query(
    `INSERT INTO record_actions (record_id, type, text) VALUES ($1,'comment',$2)`,
    [recordId, text]
  );
}

// role='owner' не читает userId ни в одном ветвлении searchRecords (RBAC-скоуп
// применяется только для 'member') — значение здесь чисто заполнитель.
const OWNER: Viewer = { userId: 0, role: 'owner', isStaff: true };

// Тесты бьют в живую базу и сами создают песочницу (тип объекта, пользователи,
// записи с лентой). В одиночку самый тяжёлый укладывается в 4 секунды, но в
// общем прогоне параллельно с остальными 75 файлами упирался в пятисекундный
// потолок vitest и падал по таймауту, а не по существу. Потолок поднят до
// минуты — как в chronicle-filters и hidden-comments, которые ходят в ту же базу.
const SLOW = { timeout: 60000 };

describe('searchRecords: tsvector-поиск по заголовку и ленте', () => {
  it('находит по заголовку (matchedIn=title) и не находит по случайному слову', SLOW, async () => {
    const ot = await makeObjectType();
    const term = `${MARK}title`;
    await makeRecord(ot, `Договор ${term} на поставку`);

    const hit = await searchRecords(term, OWNER);
    expect(hit.data.some((h) => h.matchedIn === 'title')).toBe(true);
    expect(hit.meta.total).toBeGreaterThanOrEqual(1);

    const miss = await searchRecords(`${MARK}nomatch`, OWNER);
    expect(miss.data).toEqual([]);
    expect(miss.meta.total).toBe(0);
  });

  it('находит по тексту ленты, если в заголовке слова нет (matchedIn=feed)', SLOW, async () => {
    const ot = await makeObjectType();
    const term = `${MARK}feed`;
    const recId = await makeRecord(ot, 'Запись без искомого слова в заголовке');
    await addAction(recId, `Обсуждали ${term} на созвоне`);

    const result = await searchRecords(term, OWNER);
    const hit = result.data.find((h) => h.id === recId);
    expect(hit?.matchedIn).toBe('feed');
  });

  it('не находит мягко удалённые записи (records.deleted_at)', SLOW, async () => {
    const ot = await makeObjectType();
    const term = `${MARK}deleted`;
    const recId = await makeRecord(ot, `Запись ${term}`);
    await pool.query('UPDATE records SET deleted_at = now() WHERE id=$1', [recId]);

    const result = await searchRecords(term, OWNER);
    expect(result.data.some((h) => h.id === recId)).toBe(false);
  });

  it('страницы: limit ограничивает data, total считает всё совпавшее', SLOW, async () => {
    const ot = await makeObjectType();
    const term = `${MARK}paged`;
    const idA = await makeRecord(ot, `Первая ${term}`);
    const idB = await makeRecord(ot, `Вторая ${term}`);

    const page1 = await searchRecords(term, OWNER, { page: 1, limit: 1 });
    expect(page1.data.length).toBe(1);
    expect(page1.meta.total).toBe(2);

    const page2 = await searchRecords(term, OWNER, { page: 2, limit: 1 });
    expect(page2.data.length).toBe(1);
    // Разные страницы — разные записи (без дублей/пропусков на границе).
    expect(page1.data[0]!.id).not.toBe(page2.data[0]!.id);
    expect([idA, idB]).toContain(page1.data[0]!.id);
    expect([idA, idB]).toContain(page2.data[0]!.id);
  });
});

describe('searchRecords: порядок — сначала названное запросом (жучки №151, №133)', () => {
  it('запись с запросом в названии выше записи, где он много раз в ленте', SLOW, async () => {
    const ot = await makeObjectType();
    const term = `${MARK}order`;
    // Старше по id и с длинной лентой: по одному весу ts_rank она выходила вперёд.
    const named = await makeRecord(ot, term);
    const noisy = await makeRecord(ot, 'Обращение без искомого слова в заголовке');
    for (let i = 0; i < 5; i++) await addAction(noisy, `${term} ${term} ${term} снова ${term}`);

    const result = await searchRecords(term, OWNER);
    const order = result.data.map((h) => h.id).filter((id) => id === named || id === noisy);
    expect(order).toEqual([named, noisy]);
  });
});

describe('searchRecords: поиск по номеру записи (жучок №186)', () => {
  it('номер записи важнее номера на доске и текста с пустым seq', SLOW, async () => {
    const ot = await makeObjectType();
    const direct = await makeRecord(ot, `${MARK}direct`);
    const value = String(direct);
    // По одному весу текста или id DESC эта запись уступила бы следующей.
    const onBoard = await makeRecord(ot, `${MARK}board`);
    const byText = await makeRecord(ot, value);
    await pool.query('UPDATE records SET seq=$1 WHERE id=$2', [direct, onBoard]);

    const page = await searchRecords(value, OWNER);
    const ids = page.data.map((hit) => hit.id).filter((id) => [direct, onBoard, byText].includes(id));
    expect(ids).toEqual([direct, onBoard, byText]);
    for (const q of [value, `#${value}`]) {
      const first = await searchRecords(q, OWNER, { limit: 1 });
      expect(first.data.map((hit) => hit.id)).toEqual([direct]);
    }
  });

  it('«60740» и «#60740» находят запись с этим номером первой', SLOW, async () => {
    const ot = await makeObjectType();
    const recId = await makeRecord(ot, `${MARK}number без цифр в названии`);
    for (const q of [String(recId), `#${recId}`]) {
      const result = await searchRecords(q, OWNER);
      expect(result.data[0]?.id).toBe(recId);
    }
  });
});

describe('searchRecords: RBAC сохраняется (member — только своя видимость)', () => {
  it('member без отношения к записи не находит её; автор — находит', SLOW, async () => {
    const ot = await makeObjectType();
    const term = `${MARK}rbac`;
    const author = await makeUser('rbacauthor');
    const stranger = await makeUser('rbacstranger');
    const recId = await makeRecord(ot, `Приватная запись ${term}`, author);

    const asStranger = await searchRecords(term, { userId: stranger, role: 'member', isStaff: true });
    expect(asStranger.data.some((h) => h.id === recId)).toBe(false);

    const asAuthor = await searchRecords(term, { userId: author, role: 'member', isStaff: true });
    expect(asAuthor.data.some((h) => h.id === recId)).toBe(true);
  });
});

afterAll(async () => {
  try {
    if (recordIds.length) await pool.query('DELETE FROM records WHERE id = ANY($1::bigint[])', [recordIds]);
  } catch { /* ignore cleanup failure */ }
  try {
    if (userIds.length) await pool.query('DELETE FROM users WHERE id = ANY($1::bigint[])', [userIds]);
  } catch { /* ignore cleanup failure */ }
  try {
    if (otIds.length) await pool.query('DELETE FROM object_types WHERE id = ANY($1::bigint[])', [otIds]);
  } catch { /* ignore cleanup failure */ }
  await pool.end();
});
