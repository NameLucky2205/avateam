import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { pool } from '../src/db.js';
import { getChronicle } from '../src/chronicle.js';
import type { Viewer } from '../src/records.js';
import { createTestTask, testActorId } from './task-fixture.js';

/**
 * Фильтры «Хроники».
 *
 * Регресс: лента отдавала последние N событий, а поиск, автор и чипы типов
 * считались во фронте ПОВЕРХ этой страницы. На живом аккаунте всё, что не
 * поместилось в лимит, «не находилось» — при том что период выбран шире.
 * Ровно та же поломка, что была у фильтра непрочитанных в почте.
 *
 * Проверяем на своём наборе действий: фильтр обязан находить событие, которое
 * заведомо не попало на первую страницу.
 */
const MARK = `CHRON-${Date.now()}`;
const NEEDLE = `${MARK}-иголка`;
/*
 * Название записи намеренно БЕЗ метки.
 *
 * Поиск хроники смотрит и в текст действия, и в название записи. Если метка
 * стоит в названии, под неё попадает всё, что к записи припишет аккаунт:
 * включённая автоматизация «новая задача → в работу» добавляет свой статус и
 * комментарий, и точные счётчики теста разъезжались на копии боевой базы.
 * Метка живёт только в текстах действий — их создаёт сам тест.
 */
const RECORD_TITLE = `CHRONREC-${Date.now()}`;

let viewer: Viewer;
let recordId: number;

/** Действие в ленте записи: тип и текст задаём явно. */
async function action(type: string, text: string, authorId: number | null): Promise<void> {
  await pool.query(
    `INSERT INTO record_actions (record_id, type, text, author_id) VALUES ($1, $2, $3, $4)`,
    [recordId, type, text, authorId]
  );
}

beforeAll(async () => {
  const actorId = await testActorId();
  viewer = { userId: actorId, role: 'owner', isStaff: true };
  recordId = (await createTestTask(RECORD_TITLE) as { id: number }).id;

  // Иголка — самая старая: на первой странице её не будет.
  await action('comment', NEEDLE, actorId);
  for (let i = 0; i < 30; i += 1) {
    await action('comment', `${MARK}-шум-${i}`, actorId);
  }
  await action('status_change', `${MARK}-статус`, actorId);
});

afterAll(async () => {
  await pool.query('DELETE FROM record_actions WHERE record_id = $1', [recordId]);
  await pool.query('DELETE FROM records WHERE id = $1', [recordId]);
});

describe('фильтры хроники считает сервер', () => {
  /*
   * Тестовая БД — копия боевой: поиск идёт по всему аккаунту (сотни тысяч
   * record_actions), и под параллельной нагрузкой сьютов запрос длится дольше
   * дефолтных 5 с. Запас по таймауту здесь — про данные, а не про код.
   */
  const SLOW = { timeout: 60000 };

  it('поиск находит событие, не попавшее на первую страницу', SLOW, async () => {
    // Лимит 5 — иголка гарантированно за отсечкой: она старше всего шума.
    const page = await getChronicle(viewer, { limit: 5 });
    expect(page.items.some((i) => i.text === NEEDLE)).toBe(false);

    const found = await getChronicle(viewer, { limit: 5, q: NEEDLE });
    expect(found.items.map((i) => i.text)).toContain(NEEDLE);
    expect(found.total).toBe(1);
  });

  it('total считает все подходящие события, а не только страницу', SLOW, async () => {
    const res = await getChronicle(viewer, { limit: 5, q: `${MARK}-шум-` });
    expect(res.items).toHaveLength(5);
    expect(res.total).toBe(30);
    expect(res.truncated).toBe(true);
  });

  it('группа событий разворачивается в типы record_actions', SLOW, async () => {
    const res = await getChronicle(viewer, { limit: 500, q: MARK, eventGroups: ['status_change'] });
    expect(res.total).toBe(1);
    expect(res.items[0]?.type).toBe('status_change');
  });

  it('счётчики граней не учитывают собственную грань', SLOW, async () => {
    const res = await getChronicle(viewer, { limit: 500, q: MARK, eventGroups: ['status_change'] });
    // Лента сужена до статусов, но чипы показывают, сколько будет при выборе
    // каждой группы — иначе «Комментарии» показали бы ноль и выглядели мёртвыми.
    expect(res.typeCounts.comment).toBe(31);
    expect(res.typeCounts.status_change).toBe(1);
  });

  it('выбранная неизвестная группа не превращается в «показать всё»', SLOW, async () => {
    const res = await getChronicle(viewer, { limit: 500, eventGroups: ['такой-группы-нет'] });
    expect(res.items).toEqual([]);
    expect(res.total).toBe(0);
  });

  it('спецсимволы LIKE в запросе ищутся буквально', SLOW, async () => {
    const needle = `${MARK}-100% выполнено`;
    const nearMatch = `${MARK}-1000 выполнено`;
    await action('comment', needle, viewer.userId);
    await action('comment', nearMatch, viewer.userId);

    // Без экранирования LIKE подставит ноль на место процента и найдёт оба текста.
    const literal = await getChronicle(viewer, { limit: 500, q: needle });
    expect(literal.total).toBe(1);
    expect(literal.items.map(i => i.text)).toEqual([needle]);

    // В других событиях процент может быть в названии карточки или имени автора.
    // Проверяем отдельный символ на своих действиях, включая отрицательный пример.
    const percent = await getChronicle(viewer, { limit: 500, q: '%', periodDays: 30 });
    const own = percent.items.filter(i => i.recordId === recordId);
    expect(own.map(i => i.text)).toContain(needle);
    expect(own.map(i => i.text)).not.toContain(nearMatch);
    expect(own.every(i => i.text?.includes('%'))).toBe(true);
  });

  it('фильтр по автору отбирает по author_id', SLOW, async () => {
    await action('comment', `${MARK}-без-автора`, null);

    const mine = await getChronicle(viewer, { limit: 500, q: MARK, authorId: viewer.userId });
    expect(mine.items.every((i) => i.authorId === viewer.userId)).toBe(true);
    expect(mine.items.some((i) => i.text === `${MARK}-без-автора`)).toBe(false);
  });
});
