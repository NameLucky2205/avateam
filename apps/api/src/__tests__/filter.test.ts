import { describe, it, expect } from 'vitest';
import { compileFilter, compileSort, filterHasDateOnly } from '../filter.js';

// Unit-тесты Filter DSL: корректность операторов + безопасность (whitelist, $-параметры).

describe('compileFilter — операторы', () => {
  it('eq по top-level колонке параметризуется', () => {
    const p: unknown[] = [];
    const { sql } = compileFilter({ logic: 'AND', items: [{ field: 'title', op: 'eq', value: 'x' }] }, p);
    expect(sql).toBe('r.title = $1');
    expect(p).toEqual(['x']);
  });
  it('data.* eq приводится к строке (text-колонка)', () => {
    const p: unknown[] = [];
    const { sql } = compileFilter({ logic: 'AND', items: [{ field: 'data.amount', op: 'eq', value: 5000 }] }, p);
    expect(sql).toBe("r.data->>'amount' = $1");
    expect(p).toEqual(['5000']);
  });
  it('числовое сравнение data.* — безопасный cast (нечисловое → NULL, не падение)', () => {
    const p: unknown[] = [];
    const { sql } = compileFilter({ logic: 'AND', items: [{ field: 'data.amount', op: 'gte', value: 1000 }] }, p);
    expect(sql).toContain('::numeric');
    expect(sql).toContain('CASE WHEN');
    expect(sql).toMatch(/\$1$/);
    expect(p).toEqual([1000]);
  });
  it('in → = ANY($n), data.* массив строками', () => {
    const p: unknown[] = [];
    const { sql } = compileFilter({ logic: 'AND', items: [{ field: 'data.k', op: 'in', value: [1, 2] }] }, p);
    expect(sql).toBe("r.data->>'k' = ANY($1)");
    expect(p).toEqual([['1', '2']]);
  });
  it('between → BETWEEN $a AND $b для полных timestamp и числовых полей', () => {
    const p: unknown[] = [];
    const range = ['2026-01-01T00:00:00Z', '2026-02-01T12:00:00Z'];
    const { sql } = compileFilter({ logic: 'AND', items: [{ field: 'createdAt', op: 'between', value: range }] }, p);
    expect(sql).toBe('r.created_at BETWEEN $1 AND $2');
    expect(p).toEqual(range);

    const pNum: unknown[] = [];
    expect(compileFilter({ logic: 'AND', items: [{ field: 'id', op: 'between', value: [10, 20] }] }, pNum).sql)
      .toBe('r.id BETWEEN $1 AND $2');
    expect(pNum).toEqual([10, 20]);
  });
  it('is_null / not_null — без значения', () => {
    const p: unknown[] = [];
    expect(compileFilter({ logic: 'AND', items: [{ field: 'dueAt', op: 'is_null' }] }, p).sql).toBe('r.due_at IS NULL');
    expect(p).toEqual([]);
    expect(compileFilter({ logic: 'AND', items: [{ field: 'dueAt', op: 'not_null' }] }, []).sql).toBe('r.due_at IS NOT NULL');
    // «На удаление» (жучки №163, №172).
    expect(compileFilter({ logic: 'AND', items: [{ field: 'deleteRequestedAt', op: 'not_null' }] }, []).sql)
      .toBe('r.delete_requested_at IS NOT NULL');
  });
  it('contains → ILIKE %v%', () => {
    const p: unknown[] = [];
    const { sql } = compileFilter({ logic: 'AND', items: [{ field: 'title', op: 'contains', value: 'abc' }] }, p);
    expect(sql).toBe('r.title ILIKE $1');
    expect(p).toEqual(['%abc%']);
  });
  it('contains / startswith: % и _ из ввода — буквально (жучок №186)', () => {
    const p: unknown[] = [];
    compileFilter({ logic: 'AND', items: [{ field: 'title', op: 'contains', value: '%' }] }, p);
    compileFilter({ logic: 'AND', items: [{ field: 'title', op: 'startswith', value: 'a_b' }] }, p);
    expect(p).toEqual(['%\\%%', 'a\\_b%']);
  });
  it('номер задачи на доске (seq) — числовая колонка (жучок №186)', () => {
    const p: unknown[] = [];
    expect(compileFilter({ logic: 'AND', items: [{ field: 'seq', op: 'eq', value: 2862 }] }, p).sql).toBe('r.seq = $1');
    expect(() => compileFilter({ logic: 'AND', items: [{ field: 'seq', op: 'eq', value: 'две' }] }, [])).toThrow(/число/);
  });
  it('OR + вложенные группы', () => {
    const p: unknown[] = [];
    const { sql } = compileFilter({
      logic: 'OR',
      items: [
        { field: 'title', op: 'eq', value: 'a' },
        { logic: 'AND', items: [{ field: 'status', op: 'eq', value: 'new' }] },
      ],
    }, p);
    expect(sql).toBe('r.title = $1 OR (s.key = $2)');
    expect(p).toEqual(['a', 'new']);
  });
});

describe('compileFilter — assignee (подзапрос record_assignees)', () => {
  it('eq <userId> → EXISTS с параметром', () => {
    const p: unknown[] = [];
    const { sql } = compileFilter({ logic: 'AND', items: [{ field: 'assignee', op: 'eq', value: 7 }] }, p);
    expect(sql).toBe('EXISTS (SELECT 1 FROM record_assignees ra WHERE ra.record_id = r.id AND ra.role = \'assignee\' AND ra.user_id = $1)');
    expect(p).toEqual([7]);
  });
  it('ne <userId> → NOT EXISTS', () => {
    const p: unknown[] = [];
    const { sql } = compileFilter({ logic: 'AND', items: [{ field: 'assigneeId', op: 'ne', value: 3 }] }, p);
    expect(sql).toBe('NOT EXISTS (SELECT 1 FROM record_assignees ra WHERE ra.record_id = r.id AND ra.role = \'assignee\' AND ra.user_id = $1)');
    expect(p).toEqual([3]);
  });
  it('in [userIds] → ANY($n)', () => {
    const p: unknown[] = [];
    const { sql } = compileFilter({ logic: 'AND', items: [{ field: 'assignee', op: 'in', value: [1, 2] }] }, p);
    expect(sql).toBe('EXISTS (SELECT 1 FROM record_assignees ra WHERE ra.record_id = r.id AND ra.role = \'assignee\' AND ra.user_id = ANY($1))');
    expect(p).toEqual([[1, 2]]);
  });
  it('is_null → без исполнителя (NOT EXISTS), not_null → есть исполнитель', () => {
    expect(compileFilter({ logic: 'AND', items: [{ field: 'assignee', op: 'is_null' }] }, []).sql)
      .toBe('NOT EXISTS (SELECT 1 FROM record_assignees ra WHERE ra.record_id = r.id AND ra.role = \'assignee\')');
    expect(compileFilter({ logic: 'AND', items: [{ field: 'assignee', op: 'not_null' }] }, []).sql)
      .toBe('EXISTS (SELECT 1 FROM record_assignees ra WHERE ra.record_id = r.id AND ra.role = \'assignee\')');
  });
});

describe('compileFilter — безопасность', () => {
  it('неизвестное/инъекционное поле → ошибка 400', () => {
    expect(() => compileFilter({ logic: 'AND', items: [{ field: 'r.title; DROP TABLE x', op: 'eq', value: 'x' }] }, []))
      .toThrow(/Неизвестное поле/);
  });
  it('инъекция в ключ data.* (кавычка/скобка) → ошибка', () => {
    expect(() => compileFilter({ logic: 'AND', items: [{ field: "data.x'); DROP", op: 'eq', value: 'x' }] }, []))
      .toThrow(/Недопустимый ключ/);
  });
  it('неизвестный оператор → ошибка', () => {
    expect(() => compileFilter({ logic: 'AND', items: [{ field: 'title', op: 'zzz' as never, value: 'x' }] }, []))
      .toThrow(/оператор/);
  });
  it('слишком много условий → ошибка', () => {
    const items = Array.from({ length: 60 }, () => ({ field: 'title', op: 'eq' as const, value: 'x' }));
    expect(() => compileFilter({ logic: 'AND', items }, [])).toThrow(/много условий/);
  });
});

describe('compileSort', () => {
  it('whitelist + направление + тай-брейк по id', () => {
    // Пустое значение уходит вниз при любом направлении: формально это
    // «меньшее», а на экране — записи без названия впереди работы.
    expect(compileSort([{ field: 'title', dir: 'asc' }]))
      .toBe("NULLIF(r.title::text, '') ASC NULLS LAST, r.id DESC");
  });
  it('по убыванию пустые тоже внизу, а не сверху', () => {
    expect(compileSort([{ field: 'title', dir: 'desc' }]))
      .toBe("NULLIF(r.title::text, '') DESC NULLS LAST, r.id DESC");
  });
  it('пустой/нет → дефолт r.id DESC', () => {
    expect(compileSort(undefined)).toBe('r.id DESC');
    expect(compileSort([])).toBe('r.id DESC');
  });
  it('инъекция в поле сортировки → ошибка', () => {
    expect(() => compileSort([{ field: 'title; DROP' }])).toThrow();
  });
});

/**
 * Тип значения проверяется до Postgres.
 *
 * Опечатка в дате («вчера» вместо ISO) роняла весь запрос пятисоткой: Postgres
 * отвечал 22P02, и страница выглядела сломанной вместо «поправьте фильтр».
 */
describe('compileFilter — тип значения', () => {
  const status = (fn: () => unknown): number | undefined => {
    try { fn(); return undefined; } catch (e) { return (e as { status?: number }).status; }
  };
  const one = (field: string, op: string, value: unknown) =>
    () => compileFilter({ logic: 'AND', items: [{ field, op: op as never, value }] }, []);

  it('дата-колонка не принимает нечитаемую дату', () => {
    expect(status(one('dueAt', 'gte', 'не-дата'))).toBe(400);
    expect(status(one('createdAt', 'lt', 'вчера'))).toBe(400);
  });

  it('настоящая дата проходит — в любом привычном виде', () => {
    expect(status(one('dueAt', 'gte', '2026-09-11'))).toBeUndefined();
    expect(status(one('dueAt', 'lte', '2026-09-11T18:00:00.000Z'))).toBeUndefined();
  });

  it('числовая колонка не принимает слово', () => {
    expect(status(one('teamId', 'eq', 'вторая'))).toBe(400);
    expect(status(one('teamId', 'eq', '7'))).toBeUndefined();
    expect(status(one('teamId', 'eq', '0'))).toBeUndefined();
    expect(status(one('teamId', 'eq', 0))).toBeUndefined();
  });

  it('#518: числовая колонка отклоняет пустую/пробельную строку, null в between и не-скаляры (400 вместо PG 22P02)', () => {
    for (const field of ['id', 'teamId', 'authorId', 'projectId', 'counterpartyId', 'parentId', 'seq']) {
      expect(status(one(field, 'eq', ''))).toBe(400);
      expect(status(one(field, 'eq', '   '))).toBe(400);
      expect(status(one(field, 'between', ['', '']))).toBe(400);
      expect(status(one(field, 'between', [10, '']))).toBe(400);
      expect(status(one(field, 'between', ['', 20]))).toBe(400);
      expect(status(one(field, 'between', [null, 20]))).toBe(400);
      expect(status(one(field, 'between', [10, undefined]))).toBe(400);
      expect(status(one(field, 'in', [1, '']))).toBe(400);
    }
    expect(status(one('id', 'eq', []))).toBe(400);
    expect(status(one('id', 'eq', {}))).toBe(400);
    expect(status(one('id', 'eq', Number.NaN))).toBe(400);
    expect(status(one('createdAt', 'between', ['', '']))).toBe(400);
    expect(status(one('createdAt', 'between', [null, '2026-02-01']))).toBe(400);
    expect(status(one('data.amount', 'between', [null, 100]))).toBe(400);
    expect(status(one('id', 'between', [0, 10]))).toBeUndefined();
    expect(status(one('id', 'between', ['1', ' 20 ']))).toBeUndefined();
  });

  it('проверка доходит до in и between, а не только до сравнений', () => {
    expect(status(one('dueAt', 'in', ['2026-09-11', 'позавчера']))).toBe(400);
    expect(status(one('dueAt', 'between', ['2026-09-01', 'когда-нибудь']))).toBe(400);
  });

  it('data.* остаётся как было: там своя защита приведением', () => {
    expect(status(one('data.amount', 'gte', 'не-число'))).toBeUndefined();
  });
});

describe('compileFilter — clientWaiting (клиент ждёт ответа)', () => {
  it('not_null — есть входящее без ответа после него, параметров нет', () => {
    const p: unknown[] = [];
    const { sql } = compileFilter({ logic: 'AND', items: [{ field: 'clientWaiting', op: 'not_null' }] }, p);
    expect(sql).toMatch(/^EXISTS \(/);
    expect(sql).toContain("wa.direction = 'in'");
    expect(sql).toContain("wo.direction = 'out'");
    expect(p).toEqual([]);
  });
  it('is_null — отрицание того же условия', () => {
    const { sql } = compileFilter({ logic: 'AND', items: [{ field: 'clientWaiting', op: 'is_null' }] }, []);
    expect(sql).toMatch(/^NOT EXISTS \(/);
  });
  it('другие операторы — 400, а не тихое «без условия»', () => {
    expect(() => compileFilter({ logic: 'AND', items: [{ field: 'clientWaiting', op: 'eq', value: 1 }] }, []))
      .toThrow(/не поддерживается для clientWaiting/);
  });
});

describe('compileFilter — lifeState (пресет «Активные / Архив» на сервере, жучок №133)', () => {
  const life = (value: unknown, op: 'eq' | 'ne' = 'eq') =>
    compileFilter({ logic: 'AND', items: [{ field: 'lifeState', op, value }] }, []);

  it('open — правило статуса с запасным статусом Planfix и особым этапом договора', () => {
    const p: unknown[] = [];
    const { sql } = compileFilter({ logic: 'AND', items: [{ field: 'lifeState', op: 'eq', value: 'open' }] }, p);
    expect(sql).toContain('s.active');
    expect(sql).toContain("_planfixStatus'->'isActive'");
    expect(sql).toContain("ot.key = 'contract'");
    expect(sql).toContain("ot.key = 'deal' AND s.id IS NOT NULL");
    expect(sql).toContain("s.active IS TRUE AND COALESCE(s.outcome, CASE WHEN s.key IN ('won', 'lost')");
    expect(p).toEqual([]);
  });
  it('done — отрицание того же выражения: «Активные» + «Архив» = «Все»', () => {
    const open = life('open').sql;
    expect(life('done').sql).toBe(`NOT ${open}`);
  });
  it('чужое значение и оператор — 400, значение в SQL не попадает', () => {
    expect(() => life("open'; DROP TABLE records; --")).toThrow(/lifeState/);
    expect(() => life('open', 'ne')).toThrow(/не поддерживается для lifeState/);
  });
});

describe('срок ответа обращения (slaDeadlineAt) — в фильтре и сортировке (AVA-61420)', () => {
  it('«просрочен»: срок раньше заданного момента — параметром, по колонке sla_deadline_at', () => {
    const p: unknown[] = [];
    const { sql } = compileFilter({ logic: 'AND', items: [{ field: 'slaDeadlineAt', op: 'lt', value: '2026-11-23T01:00:00Z' }] }, p);
    expect(sql).toBe('r.sla_deadline_at < $1');
    expect(p).toEqual(['2026-11-23T01:00:00Z']);
  });

  it('мусор вместо даты — 400 с именем поля, а не пятисотка', () => {
    expect(() => compileFilter({ logic: 'AND', items: [{ field: 'slaDeadlineAt', op: 'lt', value: 'вчера' }] }, []))
      .toThrow(/slaDeadlineAt/);
  });

  it('перед пагинацией общего списка убирает старые сроки закрытых обращений из очереди', () => {
    expect(compileSort([{ field: 'ticketResponseDue', dir: 'asc' }])).toBe(
      "CASE WHEN s.key IN ('resolved','closed') THEN NULL ELSE r.sla_deadline_at END ASC NULLS LAST, r.id DESC",
    );
  });

  it('сортировка по сроку ответа — на сервере, обращения без срока вниз', () => {
    expect(compileSort([{ field: 'slaDeadlineAt', dir: 'asc' }])).toContain('r.sla_deadline_at ASC NULLS LAST');
  });
});

describe('#600 — is_null / not_null учитывают пустую строку "" и пустой JSON-массив []', () => {
  it('пользовательское data.* поле считает "", пробелы и [] пустыми', () => {
    expect(compileFilter({ logic: 'AND', items: [{ field: 'data.notes', op: 'is_null' }] }, []).sql)
      .toBe("(COALESCE(TRIM(r.data->>'notes'), '') = '' OR COALESCE(r.data->'notes' = '[]'::jsonb, FALSE))");
    expect(compileFilter({ logic: 'AND', items: [{ field: 'data.notes', op: 'not_null' }] }, []).sql)
      .toBe("(COALESCE(TRIM(r.data->>'notes'), '') <> '' AND COALESCE(r.data->'notes' <> '[]'::jsonb, FALSE))");
  });

  it('текстовые системные поля (title, channel) проверяют TRIM, а date/number остаются IS NULL', () => {
    expect(compileFilter({ logic: 'AND', items: [{ field: 'title', op: 'is_null' }] }, []).sql)
      .toBe("COALESCE(TRIM(r.title), '') = ''");
    expect(compileFilter({ logic: 'AND', items: [{ field: 'channel', op: 'not_null' }] }, []).sql)
      .toBe("COALESCE(TRIM(r.data->>'channel'), '') <> ''");
    expect(compileFilter({ logic: 'AND', items: [{ field: 'id', op: 'is_null' }] }, []).sql)
      .toBe('r.id IS NULL');
    expect(compileFilter({ logic: 'AND', items: [{ field: 'dueAt', op: 'not_null' }] }, []).sql)
      .toBe('r.due_at IS NOT NULL');
  });
});

describe('#601 — фильтр по полю типа multilist (JSONB-массив)', () => {
  const opts = { fieldTypes: { tags: 'multilist' } };

  it('eq и ne проверяют вхождение элемента в JSONB-массив с фоллбеком на скаляр', () => {
    const pEq: unknown[] = [];
    const eqSql = compileFilter({ logic: 'AND', items: [{ field: 'data.tags', op: 'eq', value: 'a' }] }, pEq, opts).sql;
    expect(eqSql).toBe(
      "CASE WHEN jsonb_typeof(r.data->'tags') = 'array' THEN r.data->'tags' @> to_jsonb(ARRAY[$1::text]) ELSE r.data->>'tags' = $1 END",
    );
    expect(pEq).toEqual(['a']);

    const pNe: unknown[] = [];
    const neSql = compileFilter({ logic: 'AND', items: [{ field: 'data.tags', op: 'ne', value: 'a' }] }, pNe, opts).sql;
    expect(neSql).toBe(
      "CASE WHEN jsonb_typeof(r.data->'tags') = 'array' THEN NOT (r.data->'tags' @> to_jsonb(ARRAY[$1::text])) ELSE r.data->>'tags' <> $1 END",
    );
    expect(pNe).toEqual(['a']);
  });

  it('in использует jsonb_exists_any по text[] параметру', () => {
    const p: unknown[] = [];
    const { sql } = compileFilter({ logic: 'AND', items: [{ field: 'data.tags', op: 'in', value: ['a', 'b'] }] }, p, opts);
    expect(sql).toBe(
      "CASE WHEN jsonb_typeof(r.data->'tags') = 'array' THEN jsonb_exists_any(r.data->'tags', $1::text[]) ELSE r.data->>'tags' = ANY($1::text[]) END",
    );
    expect(p).toEqual([['a', 'b']]);
  });

  it('contains и startswith проверяют элементы массива через jsonb_array_elements_text', () => {
    const p: unknown[] = [];
    const { sql } = compileFilter({
      logic: 'AND',
      items: [
        { field: 'data.tags', op: 'contains', value: 'vip' },
        { field: 'data.tags', op: 'startswith', value: 'Мос' },
      ],
    }, p, opts);
    expect(sql).toContain("jsonb_array_elements_text(r.data->'tags') AS elem WHERE elem ILIKE $1");
    expect(sql).toContain("jsonb_array_elements_text(r.data->'tags') AS elem WHERE elem ILIKE $2");
    expect(p).toEqual(['%vip%', 'Мос%']);
  });

  it('неподдерживаемые операторы порядка на multilist отклоняются с 400', () => {
    for (const op of ['gt', 'gte', 'lt', 'lte'] as const) {
      expect(() => compileFilter({ logic: 'AND', items: [{ field: 'data.tags', op, value: 'a' }] }, [], opts))
        .toThrow(/не поддерживается для набора значений/);
    }
    expect(() => compileFilter({ logic: 'AND', items: [{ field: 'data.tags', op: 'between', value: ['a', 'b'] }] }, [], opts))
      .toThrow(/не поддерживается для набора значений/);
  });
});

describe('#602 — календарные даты YYYY-MM-DD сравниваются в часовом поясе пользователя/аккаунта', () => {
  const msk = { timeZone: 'Europe/Moscow' }; // UTC+3
  const ykt = { timeZone: 'Asia/Yakutsk' };  // UTC+9

  it('lte включает весь календарный день в поясе пользователя (не обрезает по 00:00 UTC)', () => {
    const p: unknown[] = [];
    const { sql } = compileFilter(
      { logic: 'AND', items: [{ field: 'createdAt', op: 'lte', value: '2026-12-27' }] },
      p,
      msk,
    );
    expect(sql).toBe('r.created_at < $1');
    expect(p).toEqual(['2026-12-27T21:00:00.000Z']);
  });

  it('eq, ne, gt, gte, lt строят точные границы суток [start, nextStart) в Asia/Yakutsk', () => {
    const pEq: unknown[] = [];
    expect(compileFilter({ logic: 'AND', items: [{ field: 'dueAt', op: 'eq', value: '2026-12-27' }] }, pEq, ykt).sql)
      .toBe('(r.due_at >= $1 AND r.due_at < $2)');
    expect(pEq).toEqual(['2026-12-26T15:00:00.000Z', '2026-12-27T15:00:00.000Z']);

    const pNe: unknown[] = [];
    expect(compileFilter({ logic: 'AND', items: [{ field: 'dueAt', op: 'ne', value: '2026-12-27' }] }, pNe, ykt).sql)
      .toBe('(r.due_at < $1 OR r.due_at >= $2)');
    expect(pNe).toEqual(['2026-12-26T15:00:00.000Z', '2026-12-27T15:00:00.000Z']);

    const pGte: unknown[] = [];
    expect(compileFilter({ logic: 'AND', items: [{ field: 'dueAt', op: 'gte', value: '2026-12-27' }] }, pGte, ykt).sql)
      .toBe('r.due_at >= $1');
    expect(pGte).toEqual(['2026-12-26T15:00:00.000Z']);

    const pLt: unknown[] = [];
    expect(compileFilter({ logic: 'AND', items: [{ field: 'dueAt', op: 'lt', value: '2026-12-27' }] }, pLt, ykt).sql)
      .toBe('r.due_at < $1');
    expect(pLt).toEqual(['2026-12-26T15:00:00.000Z']);

    const pGt: unknown[] = [];
    expect(compileFilter({ logic: 'AND', items: [{ field: 'dueAt', op: 'gt', value: '2026-12-27' }] }, pGt, ykt).sql)
      .toBe('r.due_at >= $1');
    expect(pGt).toEqual(['2026-12-27T15:00:00.000Z']);
  });

  it('between с календарными датами включает весь последний день до полуночи следующих суток', () => {
    const p: unknown[] = [];
    const { sql } = compileFilter(
      { logic: 'AND', items: [{ field: 'createdAt', op: 'between', value: ['2026-01-01', '2026-02-01'] }] },
      p,
    );
    expect(sql).toBe('(r.created_at >= $1 AND r.created_at < $2)');
    expect(p).toEqual(['2026-01-01T00:00:00.000Z', '2026-02-02T00:00:00.000Z']);

    const pMsk: unknown[] = [];
    expect(compileFilter(
      { logic: 'AND', items: [{ field: 'createdAt', op: 'between', value: ['2026-12-25', '2026-12-27'] }] },
      pMsk,
      msk,
    ).sql).toBe('(r.created_at >= $1 AND r.created_at < $2)');
    expect(pMsk).toEqual(['2026-12-24T21:00:00.000Z', '2026-12-27T21:00:00.000Z']);
  });

  it('in с календарными датами разворачивается в OR по суточным интервалам', () => {
    const p: unknown[] = [];
    const { sql } = compileFilter(
      { logic: 'AND', items: [{ field: 'createdAt', op: 'in', value: ['2026-12-26', '2026-12-27'] }] },
      p,
      msk,
    );
    expect(sql).toBe('((r.created_at >= $1 AND r.created_at < $2) OR (r.created_at >= $3 AND r.created_at < $4))');
    expect(p).toEqual([
      '2026-12-25T21:00:00.000Z', '2026-12-26T21:00:00.000Z',
      '2026-12-26T21:00:00.000Z', '2026-12-27T21:00:00.000Z',
    ]);
  });

  it('отклоняет несуществующие календарные даты (2026-02-31) и безопасно фоллбечится при невалидном timeZone', () => {
    expect(() => compileFilter(
      { logic: 'AND', items: [{ field: 'createdAt', op: 'lte', value: '2026-02-31' }] },
      [],
      msk,
    )).toThrow(/дата/);

    const p: unknown[] = [];
    const { sql } = compileFilter(
      { logic: 'AND', items: [{ field: 'createdAt', op: 'lte', value: '2026-12-27' }] },
      p,
      { timeZone: "UTC'; DROP TABLE records; --" },
    );
    expect(sql).toBe('r.created_at < $1');
    expect(sql).not.toContain('DROP');
    expect(p).toEqual(['2026-12-28T00:00:00.000Z']);
  });
});

describe('#603 — contains / startswith на числовых полях приводят колонку к text и принимают числа', () => {
  it('числовые системные колонки (id, seq, teamId) кастуются к ::text для ILIKE', () => {
    const p: unknown[] = [];
    const { sql } = compileFilter({
      logic: 'AND',
      items: [
        { field: 'id', op: 'contains', value: 42 },
        { field: 'seq', op: 'startswith', value: '28' },
        { field: 'teamId', op: 'contains', value: '100%' },
      ],
    }, p);
    expect(sql).toBe('r.id::text ILIKE $1 AND r.seq::text ILIKE $2 AND r.team_id::text ILIKE $3');
    expect(p).toEqual(['%42%', '28%', '%100\\%%']);
  });

  it('data.* числовые поля принимают числовое value в contains / startswith без 400', () => {
    const p: unknown[] = [];
    const { sql } = compileFilter({
      logic: 'AND',
      items: [
        { field: 'data.amount', op: 'contains', value: 500 },
        { field: 'data.amount', op: 'startswith', value: 12 },
      ],
    }, p, { fieldTypes: { amount: 'money' } });
    expect(sql).toBe("r.data->>'amount' ILIKE $1 AND r.data->>'amount' ILIKE $2");
    expect(p).toEqual(['%500%', '12%']);
  });

  it('невалидные значения (null, NaN, объект) в contains по-прежнему отклоняются с 400', () => {
    for (const badVal of [null, undefined, Number.NaN, {}]) {
      expect(() => compileFilter({ logic: 'AND', items: [{ field: 'id', op: 'contains', value: badVal }] }, []))
        .toThrow(/строковое value/);
    }
  });
});

describe('L5 + datetime — looksLikeDate отвергает JS-числа, а data.* типа datetime поддерживает границы YYYY-MM-DD', () => {
  const mskDatetime = { timeZone: 'Europe/Moscow', fieldTypes: { meeting_at: 'datetime' } };
  const yktDatetime = { timeZone: 'Asia/Yakutsk', fieldTypes: { meeting_at: 'datetime' } };

  it('L5: JS-числа (timestamp/0/123) отклоняются с 400 на date-колонках и custom datetime полях', () => {
    for (const bad of [0, 12345, Date.now(), Number.NaN]) {
      expect(() => compileFilter({ logic: 'AND', items: [{ field: 'createdAt', op: 'gte', value: bad }] }, []))
        .toThrow(/дата/);
      expect(() => compileFilter({ logic: 'AND', items: [{ field: 'dueAt', op: 'eq', value: bad }] }, []))
        .toThrow(/дата/);
      expect(() => compileFilter(
        { logic: 'AND', items: [{ field: 'data.meeting_at', op: 'gte', value: bad }] },
        [],
        mskDatetime,
      )).toThrow(/дата/);
    }
  });

  it('data.* типа datetime строит безопасный CASE WHEN ...::timestamptz и границы суток в часовом поясе', () => {
    const pEq: unknown[] = [];
    const eqSql = compileFilter(
      { logic: 'AND', items: [{ field: 'data.meeting_at', op: 'eq', value: '2026-12-27' }] },
      pEq,
      yktDatetime,
    ).sql;
    expect(eqSql).toContain("CASE WHEN r.data->>'meeting_at' ~ ");
    expect(eqSql).toContain("::timestamptz END >= $1");
    expect(eqSql).toContain("::timestamptz END < $2");
    expect(pEq).toEqual(['2026-12-26T15:00:00.000Z', '2026-12-27T15:00:00.000Z']);

    const pLte: unknown[] = [];
    const lteSql = compileFilter(
      { logic: 'AND', items: [{ field: 'data.meeting_at', op: 'lte', value: '2026-12-27' }] },
      pLte,
      mskDatetime,
    ).sql;
    expect(lteSql).toContain("::timestamptz END < $1");
    expect(pLte).toEqual(['2026-12-27T21:00:00.000Z']);

    const pBetween: unknown[] = [];
    const betweenSql = compileFilter(
      { logic: 'AND', items: [{ field: 'data.meeting_at', op: 'between', value: ['2026-12-25', '2026-12-27'] }] },
      pBetween,
      mskDatetime,
    ).sql;
    expect(betweenSql).toContain("::timestamptz END >= $1 AND ");
    expect(betweenSql).toContain("::timestamptz END < $2");
    expect(pBetween).toEqual(['2026-12-24T21:00:00.000Z', '2026-12-27T21:00:00.000Z']);

    const pIn: unknown[] = [];
    const inSql = compileFilter(
      { logic: 'AND', items: [{ field: 'data.meeting_at', op: 'in', value: ['2026-12-26', '2026-12-27'] }] },
      pIn,
      mskDatetime,
    ).sql;
    expect(inSql).toContain(' OR ');
    expect(pIn).toEqual([
      '2026-12-25T21:00:00.000Z', '2026-12-26T21:00:00.000Z',
      '2026-12-26T21:00:00.000Z', '2026-12-27T21:00:00.000Z',
    ]);

    const pIso: unknown[] = [];
    const isoSql = compileFilter(
      { logic: 'AND', items: [{ field: 'data.meeting_at', op: 'gte', value: '2026-12-27T10:00:00+03:00' }] },
      pIso,
      mskDatetime,
    ).sql;
    expect(isoSql).toContain("::timestamptz END >= $1");
    expect(pIso).toEqual(['2026-12-27T10:00:00+03:00']);

    expect(() => compileFilter(
      { logic: 'AND', items: [{ field: 'data.meeting_at', op: 'lte', value: 'не-дата' }] },
      [],
      mskDatetime,
    )).toThrow(/дата/);
  });

  it('filterHasDateOnly находит календарные даты в простых и вложенных условиях', () => {
    expect(filterHasDateOnly(undefined)).toBe(false);
    expect(filterHasDateOnly({ logic: 'AND', items: [{ field: 'title', op: 'eq', value: 'abc' }] })).toBe(false);
    expect(filterHasDateOnly({ logic: 'AND', items: [{ field: 'createdAt', op: 'lte', value: '2026-12-27' }] })).toBe(true);
    expect(filterHasDateOnly({
      logic: 'AND',
      items: [{ logic: 'OR', items: [{ field: 'data.meeting_at', op: 'between', value: ['2026-12-25', '2026-12-27'] }] }],
    })).toBe(true);
  });
});
