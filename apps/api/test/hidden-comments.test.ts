import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { pool } from '../src/db.js';
import { accountId } from '../src/metamodel.js';
import { addComment, getRecord, listRecordActionsBefore, type Viewer } from '../src/records.js';
import { getChronicle } from '../src/chronicle.js';
import { searchRecords } from '../src/search.js';
import { createTestTask, testActorId } from './task-fixture.js';

/**
 * Внутренние комментарии (is_hidden) и внешний пользователь.
 *
 * Правило: внутренний комментарий — обсуждение команды по ходу переписки с
 * клиентом. Его видят все сотрудники (включая аудитора — он внутри компании),
 * и не видит внешний пользователь: клиент или контакт с личным кабинетом,
 * у которого users.is_staff = FALSE (миграция 0066).
 *
 * Проверяем ВСЕ каналы, по которым текст ленты уходит наружу: карточка записи,
 * догрузка более ранних действий, общая хроника аккаунта и сквозной поиск.
 */
const MARK = `HID-${Date.now()}`;
const PUBLIC_TEXT = `${MARK} публичный ответ клиенту`;
const HIDDEN_TEXT = `${MARK} внутреннее обсуждение скидки`;

let staff: Viewer;
let external: Viewer;
let externalUserId = 0;
let recordId = 0;

beforeAll(async () => {
  const acc = await accountId();
  const actorId = await testActorId();
  staff = { userId: actorId, role: 'owner', isStaff: true };

  // Внешний пользователь: личный кабинет есть, статуса сотрудника нет.
  // Задаётся ТИПОМ учётной записи (kind='client'); is_staff — производная
  // колонка, писать в неё нельзя (миграция 0067).
  externalUserId = Number(
    (
      await pool.query(
        `INSERT INTO users (account_id, login, name, surname, role, kind)
         VALUES ($1, $2, 'Клиент', 'Внешний', 'member', 'client') RETURNING id`,
        [acc, `${MARK}-client`]
      )
    ).rows[0].id
  );
  external = { userId: externalUserId, role: 'member', isStaff: false };

  const task = (await createTestTask(`${MARK}-заявка`)) as { id: number };
  recordId = task.id;

  // Внешнему пользователю запись должна быть видна, иначе тест проверял бы
  // видимость записи, а не фильтрацию комментариев.
  await pool.query(
    `INSERT INTO record_assignees (record_id, user_id, role) VALUES ($1, $2, 'participant')
     ON CONFLICT DO NOTHING`,
    [recordId, externalUserId]
  );

  await addComment(recordId, PUBLIC_TEXT, actorId);
  await addComment(recordId, HIDDEN_TEXT, actorId, { isHidden: true });
});

/** Тексты комментариев ленты записи глазами конкретного зрителя. */
async function feedTexts(viewer: Viewer): Promise<string[]> {
  const rec = (await getRecord(recordId, viewer)) as { actions: { text: string | null }[] } | null;
  return (rec?.actions ?? []).map((a) => a.text ?? '');
}

describe('внутренние комментарии: карточка записи', () => {
  it('сотрудник видит и публичный, и внутренний', async () => {
    const texts = await feedTexts(staff);
    expect(texts).toContain(PUBLIC_TEXT);
    expect(texts).toContain(HIDDEN_TEXT);
  });

  it('внешний пользователь видит только публичный', async () => {
    const texts = await feedTexts(external);
    expect(texts).toContain(PUBLIC_TEXT);
    expect(texts).not.toContain(HIDDEN_TEXT);
  });

  it('счётчик ленты у внешнего не учитывает скрытые', async () => {
    const asStaff = (await getRecord(recordId, staff)) as { actionsMeta: { total: number } };
    const asExternal = (await getRecord(recordId, external)) as { actionsMeta: { total: number } };
    // Иначе внешний увидит «есть ещё сообщения», которых ему не покажут.
    expect(asExternal.actionsMeta.total).toBe(asStaff.actionsMeta.total - 1);
  });

  it('внутренний вызов без viewer видит всё (сценарии, воркер)', async () => {
    const rec = (await getRecord(recordId)) as { actions: { text: string | null }[] };
    expect(rec.actions.map((a) => a.text ?? '')).toContain(HIDDEN_TEXT);
  });
});

describe('внутренние комментарии: закреплённые', () => {
  it('закрепление не выносит внутренний комментарий наружу', async () => {
    // Закреплённые подтягиваются отдельным запросом мимо окна пагинации —
    // если фильтр забыт там, «замок» обходится одним нажатием «закрепить».
    await pool.query(
      `UPDATE record_actions SET is_pinned = true WHERE record_id = $1 AND text = $2`,
      [recordId, HIDDEN_TEXT]
    );
    try {
      expect(await feedTexts(external)).not.toContain(HIDDEN_TEXT);
      expect(await feedTexts(staff)).toContain(HIDDEN_TEXT);
    } finally {
      await pool.query(
        `UPDATE record_actions SET is_pinned = false WHERE record_id = $1 AND text = $2`,
        [recordId, HIDDEN_TEXT]
      );
    }
  });
});

describe('внутренние комментарии: догрузка ленты', () => {
  it('пагинация не отдаёт внутренние внешнему пользователю', async () => {
    const maxId = Number(
      (await pool.query('SELECT max(id) AS m FROM record_actions WHERE record_id=$1', [recordId]))
        .rows[0].m
    );
    const page = await listRecordActionsBefore(recordId, maxId + 1, 100, external);
    expect(page.actions.map((a: { text: string | null }) => a.text ?? '')).not.toContain(HIDDEN_TEXT);

    const forStaff = await listRecordActionsBefore(recordId, maxId + 1, 100, staff);
    expect(forStaff.actions.map((a: { text: string | null }) => a.text ?? '')).toContain(HIDDEN_TEXT);
  });
});

describe('внутренние комментарии: хроника аккаунта', () => {
  // Хроника идёт по всему аккаунту копии боевой БД — под параллельной
  // нагрузкой сьютов 5 с дефолтного таймаута не хватает.
  const SLOW = { timeout: 60000 };

  it('внешний не видит внутренний комментарий в общей ленте', SLOW, async () => {
    const { items } = await getChronicle(external, { limit: 200 });
    expect(items.map((i) => i.text ?? '')).not.toContain(HIDDEN_TEXT);
  });

  it('сотрудник видит', SLOW, async () => {
    const { items } = await getChronicle(staff, { limit: 200 });
    expect(items.map((i) => i.text ?? '')).toContain(HIDDEN_TEXT);
  });
});

describe('внутренние комментарии: сквозной поиск', () => {
  const SLOW = { timeout: 60000 };

  it('внешний не находит запись по тексту внутреннего обсуждения', SLOW, async () => {
    // Само попадание в выдачу выдаёт содержимое: «по слову скидка нашлась ваша
    // заявка» — уже утечка, даже без показа текста.
    const { data: hits } = await searchRecords('внутреннее обсуждение скидки', external);
    expect(hits.some((h) => h.id === recordId)).toBe(false);
  });

  it('сотрудник находит', SLOW, async () => {
    const { data: hits } = await searchRecords('внутреннее обсуждение скидки', staff);
    expect(hits.some((h) => h.id === recordId)).toBe(true);
  });
});

afterAll(async () => {
  try {
    await pool.query('DELETE FROM record_assignees WHERE user_id = $1', [externalUserId]);
    await pool.query(`DELETE FROM records WHERE title LIKE '%' || $1 || '%'`, [MARK]);
    await pool.query('DELETE FROM users WHERE id = $1', [externalUserId]);
  } catch {
    /* ignore cleanup failure */
  }
  await pool.end();
});
