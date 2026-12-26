import { describe, expect, test } from 'vitest';
import {
  BLOCKED_BULK_LIMIT, blockedBulkQuestion, boardCountLabel, boardCounts, boardNumberTitle, cardsInColumn,
  collectCardMetaOptions, confirmBlockedClose, findBlockedTasks,
  formatBlockedBadgeLabel, formatBlockedBadgeTitle, isCompletingStatus, matchesBlockerFilter, matchesCardMetaFilters,
  NO_DISCIPLINE, openBlockerDropMessage, openCardCount, severityBadgeClass,
} from './board-cards';
import type { RecordLink } from '../api';
import { overdueDays } from './board-colors';

describe('подпись доски в списке (жучок №135)', () => {
  test('всегда оба числа: открыто по статусу из всех карточек', () => {
    expect(boardCountLabel({ cardCount: 3, totalCount: 120 })).toBe('открыто 3 из 120');
  });

  test('всё открыто — тоже оба числа, а не «3 задач»', () => {
    expect(boardCountLabel({ cardCount: 3, totalCount: 3 })).toBe('открыто 3 из 3');
  });

  test('пустая доска — «нет задач»', () => {
    expect(boardCountLabel({ cardCount: 0, totalCount: 0 })).toBe('нет задач');
  });

  test('старый ответ без totalCount не даёт «открыто 3 из 0»', () => {
    expect(boardCountLabel({ cardCount: 3 })).toBe('открыто 3 из 3');
  });

  test('оба счётчика считаются из одного списка карточек', () => {
    const cards = [{ statusActive: false }, { statusActive: true }, { statusActive: null }];
    expect(boardCounts(cards)).toEqual({ cardCount: 2, totalCount: 3 });
  });

  test('снятая с доски карточка уходит из обоих чисел', () => {
    const before = [{ statusActive: false }, { statusActive: true }];
    expect(boardCounts(before.slice(1))).toEqual({ cardCount: 1, totalCount: 1 });
  });
});

describe('счётчик задач доски', () => {
  test('выполненные карточки в остаток работы не попадают', () => {
    const cards = [
      { statusActive: false },
      { statusActive: false },
      { statusActive: true },
    ];

    expect(openCardCount(cards)).toBe(1);
  });

  test('доска, где всё сделано, показывает ноль, а не число карточек', () => {
    expect(openCardCount([{ statusActive: false }, { statusActive: false }])).toBe(0);
  });

  test('запись без статуса считается незакрытой: неизвестное — не сделанное', () => {
    expect(openCardCount([{ statusActive: null }])).toBe(1);
  });

  test('пустая доска — ноль', () => {
    expect(openCardCount([])).toBe(0);
  });
});

describe('порядок карточек в колонке', () => {
  const cards = [
    { id: 3, columnId: 1, rank: 300 },
    { id: 1, columnId: 1, rank: 100 },
    { id: 9, columnId: 2, rank: 50 },
    { id: 2, columnId: 1, rank: 200 },
  ];

  test('карточки идут по рангу, а не в порядке прихода с сервера', () => {
    expect(cardsInColumn(cards, 1).map((c) => c.id)).toEqual([1, 2, 3]);
  });

  test('чужая колонка не примешивается', () => {
    expect(cardsInColumn(cards, 2).map((c) => c.id)).toEqual([9]);
  });

  test('перенос вверх виден сразу: новый ранг сразу меняет место карточки', () => {
    // Так доска обновляет себя после броска — меняет ранг, не трогая массив.
    const moved = cards.map((c) => (c.id === 3 ? { ...c, rank: 50 } : c));

    expect(cardsInColumn(moved, 1).map((c) => c.id)).toEqual([3, 1, 2]);
  });

  test('равные ранги не перескакивают при перерисовке: тай-брейк по id', () => {
    const tied = [
      { id: 7, columnId: 1, rank: 10 },
      { id: 4, columnId: 1, rank: 10 },
    ];

    expect(cardsInColumn(tied, 1).map((c) => c.id)).toEqual([4, 7]);
    expect(cardsInColumn([...tied].reverse(), 1).map((c) => c.id)).toEqual([4, 7]);
  });

  test('исходный список не меняется — сортируем копию', () => {
    const source = [
      { id: 2, columnId: 1, rank: 20 },
      { id: 1, columnId: 1, rank: 10 },
    ];
    cardsInColumn(source, 1);

    expect(source.map((c) => c.id)).toEqual([2, 1]);
  });
});

describe('автосортировка колонки', () => {
  const cards = [
    { id: 1, columnId: 1, rank: 10, priority: 3, statusActive: true, dueAt: '2026-09-20T09:00:00Z' },
    { id: 2, columnId: 1, rank: 20, priority: 1, statusActive: true, dueAt: '2026-09-25T09:00:00Z' },
    { id: 3, columnId: 1, rank: 30, priority: null, statusActive: false, dueAt: null },
    { id: 4, columnId: 1, rank: 40, priority: 2, statusActive: true, dueAt: null },
  ];

  test('«сначала важные»: высокий приоритет наверх, без приоритета — в конец', () => {
    expect(cardsInColumn(cards, 1, { sort: 'priority' }).map((c) => c.id)).toEqual([2, 4, 1, 3]);
  });

  test('«сначала срочные»: ближайший срок наверх, бессрочные — в конец', () => {
    expect(cardsInColumn(cards, 1, { sort: 'due' }).map((c) => c.id)).toEqual([1, 2, 3, 4]);
  });

  test('выполненные уходят вниз, не пропадая из колонки', () => {
    expect(cardsInColumn(cards, 1, { doneLast: true }).map((c) => c.id)).toEqual([1, 2, 4, 3]);
  });

  test('правило «выполненные вниз» сильнее приоритета', () => {
    const done = [
      { id: 1, columnId: 1, rank: 10, priority: 3, statusActive: true },
      { id: 2, columnId: 1, rank: 20, priority: 1, statusActive: false },
    ];

    expect(cardsInColumn(done, 1, { sort: 'priority', doneLast: true }).map((c) => c.id)).toEqual([1, 2]);
  });

  test('без настроек порядок прежний — раскладка мышью', () => {
    expect(cardsInColumn(cards, 1).map((c) => c.id)).toEqual([1, 2, 3, 4]);
  });
});

describe('подпись номера карточки (жучок №150)', () => {
  test('номер на доске отличается от номера записи — называем оба', () => {
    expect(boardNumberTitle(2862, 55740)).toBe('Номер на доске #2862. В «Задачах», в поиске и в ссылке эта задача — #55740');
  });
  test('номера на доске нет — один номер записи', () => {
    expect(boardNumberTitle(null, 55740)).toBe('Номер задачи #55740');
    expect(boardNumberTitle(55740, 55740)).toBe('Номер задачи #55740');
  });
});

describe('дни просрочки — по календарю, как во всём приложении (жучок №150)', () => {
  const now = new Date(2026, 9, 18, 10, 0);
  test('срок вчера вечером утром уже просрочен на день', () => {
    expect(overdueDays(new Date(2026, 9, 17, 18, 0).toISOString(), now)).toBe(1);
  });
  test('срок сегодня — даже прошедший час — ещё не просрочен', () => {
    expect(overdueDays(new Date(2026, 9, 18, 9, 0).toISOString(), now)).toBe(0);
    expect(overdueDays(new Date(2026, 9, 18, 23, 59).toISOString(), now)).toBe(0);
  });
  test('срок впереди и пустой срок — ноль', () => {
    expect(overdueDays(new Date(2026, 9, 20).toISOString(), now)).toBe(0);
    expect(overdueDays(null, now)).toBe(0);
  });
  test('считаем дни, а не сутки', () => {
    expect(overdueDays(new Date(2026, 9, 8, 23, 0).toISOString(), now)).toBe(10);
  });
});

describe('связи и фильтры блокеров на доске (GitLab #335)', () => {
  test('форматирует подпись «Ждёт AVA-…» для одного, нескольких и без ключей', () => {
    expect(formatBlockedBadgeLabel({ blockedByCount: 0 })).toBe('');
    expect(formatBlockedBadgeLabel({ blockedByCount: 1, blockedByKeys: ['AVA-61234'] })).toBe('Ждёт AVA-61234');
    expect(formatBlockedBadgeLabel({ blockedByCount: 3, blockedByKeys: ['AVA-61234', 'AVA-61235', 'AVA-61236'] }))
      .toBe('Ждёт AVA-61234 +2');
    expect(formatBlockedBadgeLabel({ blockedByCount: 2 })).toBe('Ждёт (2)');
  });

  test('форматирует подсказку и предупреждение при переносе в «Готово»', () => {
    const card = {
      blockedByCount: 2,
      blockedByKeys: ['AVA-61234', 'AVA-61235'],
      blockedBy: [
        { id: 61234, key: 'AVA-61234', title: 'Баг API' },
        { id: 61235, key: 'AVA-61235', title: 'Схема БД' },
      ],
    };
    expect(formatBlockedBadgeTitle(card)).toBe('Заблокирована (2): AVA-61234 — Баг API, AVA-61235 — Схема БД');
    expect(openBlockerDropMessage(card, 'Готово')).toBe('Задача заблокирована: Ждёт AVA-61234 +1. Всё равно перенести в «Готово»?');
  });

  test('фильтр «Заблокированные» и «Блокирует»', () => {
    const blocked = { blockedByCount: 1, blockingCount: 0 };
    const blocking = { blockedByCount: 0, blockingCount: 2 };
    const plain = { blockedByCount: 0, blockingCount: 0 };
    expect(matchesBlockerFilter(blocked, 'blocked')).toBe(true);
    expect(matchesBlockerFilter(blocking, 'blocked')).toBe(false);
    expect(matchesBlockerFilter(blocking, 'blocking')).toBe(true);
    expect(matchesBlockerFilter(blocked, 'blocking')).toBe(false);
    expect(matchesBlockerFilter(plain, 'all')).toBe(true);
  });
});

describe('серьёзность, компонент и окружение на карточках доски (GitLab #338)', () => {
  test('цвет только у P0 (красный) и P1 (янтарный); P2 и P3 — строго нейтральные', () => {
    const p0 = severityBadgeClass('P0');
    const p1 = severityBadgeClass('P1');
    const p2 = severityBadgeClass('P2');
    const p3 = severityBadgeClass('P3');

    expect(p0).toContain('bg-status-danger-bg');
    expect(p0).toContain('text-status-danger-fg');
    expect(p1).toContain('bg-[var(--tone-warning-bg)]');
    expect(p1).toContain('text-[var(--tone-warning-fg)]');

    for (const neutral of [p2, p3]) {
      expect(neutral).toContain('text-muted-foreground');
      expect(neutral).not.toContain('danger');
      expect(neutral).not.toContain('warning');
      expect(neutral).not.toContain('amber');
      expect(neutral).not.toContain('red');
      expect(neutral).not.toContain('green');
    }
  });

  test('matchesCardMetaFilters фильтрует по severity, component и environment', () => {
    const card = { severity: 'P0', component: 'security', environment: 'prod' };
    expect(matchesCardMetaFilters(card, {})).toBe(true);
    expect(matchesCardMetaFilters(card, { severity: 'P0', component: 'security', environment: 'prod' })).toBe(true);
    expect(matchesCardMetaFilters(card, { severity: 'P1' })).toBe(false);
    expect(matchesCardMetaFilters(card, { component: 'api' })).toBe(false);
    expect(matchesCardMetaFilters(card, { environment: 'staging' })).toBe(false);
  });

  test('matchesCardMetaFilters фильтрует по направлению и находит задачи без него (GitLab #359)', () => {
    const design = { discipline: 'design' };
    expect(matchesCardMetaFilters(design, { discipline: 'design' })).toBe(true);
    expect(matchesCardMetaFilters(design, { discipline: 'UX/UI' })).toBe(true);
    expect(matchesCardMetaFilters(design, { discipline: 'backend' })).toBe(false);
    expect(matchesCardMetaFilters(design, { discipline: NO_DISCIPLINE })).toBe(false);
    expect(matchesCardMetaFilters({}, { discipline: NO_DISCIPLINE })).toBe(true);
    expect(matchesCardMetaFilters({ discipline: 'чужое' }, { discipline: NO_DISCIPLINE })).toBe(true);
    expect(matchesCardMetaFilters({}, { discipline: 'backend' })).toBe(false);
    expect(matchesCardMetaFilters({}, { discipline: null })).toBe(true);
  });

  test('collectCardMetaOptions объединяет канонические пресеты и кастомные значения с доски', () => {
    const opts = collectCardMetaOptions([
      { component: 'billing', environment: 'saastest' },
      { component: 'API', environment: 'PROD' },
    ]);
    expect(opts.components).toContain('api');
    expect(opts.components).toContain('billing');
    expect(opts.environments).toContain('prod');
    expect(opts.environments).toContain('saastest');
  });
});

describe('блокер вне «Разработки»: общая карточка, список, общий канбан', () => {
  const link = (otherId: number, patch: Partial<RecordLink> = {}): RecordLink => ({
    id: otherId, fromId: otherId, toId: 1, kind: 'blocks', dir: 'in', otherId,
    otherTitle: `Задача ${otherId}`, otherTypeKey: 'task', otherStatusKey: 'new', otherStatusName: 'Новая',
    otherOpen: true, ...patch,
  } as RecordLink);

  test('завершающий статус — конечный, но не отмена', () => {
    expect(isCompletingStatus({ key: 'done', active: false })).toBe(true);
    expect(isCompletingStatus({ key: 'released', active: false })).toBe(true);
    expect(isCompletingStatus({ key: 'cancelled', active: false })).toBe(false);
    expect(isCompletingStatus({ key: 'in_progress', active: true })).toBe(false);
    expect(isCompletingStatus(undefined)).toBe(false);
  });

  test('вопрос задаёт диалог; без диалога и при ошибке чтения связей завершение не блокируется', async () => {
    const calls: Array<[number, string | undefined]> = [];
    const dialog = (answer: boolean) => ({
      ask: async (id: number, column?: string) => { calls.push([id, column]); return answer; },
    });
    expect(await confirmBlockedClose(dialog(false), 7)).toBe(false);
    expect(await confirmBlockedClose(dialog(true), 7, 'Готово')).toBe(true);
    expect(calls).toEqual([[7, undefined], [7, 'Готово']]);
    expect(await confirmBlockedClose(null, 7)).toBe(true);
    expect(await confirmBlockedClose({ ask: async () => { throw new Error('сеть'); } }, 7)).toBe(true);
  });

  test('пакет находит заблокированные той же проверкой, что диалог, и не падает на ошибке связей', async () => {
    const links: Record<number, RecordLink[]> = {
      1: [link(8)],
      2: [link(9, { otherOpen: false })],
      3: [link(10), link(11, { kind: 'depends', dir: 'out' }), link(12, { kind: 'rel' })],
    };
    const blocked = await findBlockedTasks([1, 2, 3, 4], async (id) => {
      if (id === 4) throw new Error('нет доступа');
      return links[id]!;
    });
    expect(blocked.map((b) => [b.id, b.card.blockedByCount])).toEqual([[1, 1], [3, 2]]);
    expect(blockedBulkQuestion(blocked))
      .toBe('Задачи заблокированы: AVA-1 (ждёт AVA-8), AVA-3 (ждёт AVA-10 +1).\n\nВсё равно завершить выбранное?');
    expect(blockedBulkQuestion(blocked.slice(0, 1)))
      .toBe('Задача заблокирована: AVA-1 (ждёт AVA-8).\n\nВсё равно завершить выбранное?');
  });

  test('выбор больше предела на блокеры не проверяется вовсе', async () => {
    let asked = 0;
    const ids = Array.from({ length: BLOCKED_BULK_LIMIT + 1 }, (_, i) => i + 1);
    expect(await findBlockedTasks(ids, async () => { asked += 1; return [link(99)]; })).toEqual([]);
    expect(asked).toBe(0);
  });
});
