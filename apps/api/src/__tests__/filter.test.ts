import { describe, it, expect } from 'vitest';
import { compileFilter, compileSort } from '../filter.js';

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
  it('between → BETWEEN $a AND $b', () => {
    const p: unknown[] = [];
    // Значения настоящие: createdAt — timestamptz, и «a»/«b» Postgres не принял
    // бы всё равно; теперь это отсекается на входе, а не пятисоткой.
    const range = ['2026-01-01', '2026-02-01'];
    const { sql } = compileFilter({ logic: 'AND', items: [{ field: 'createdAt', op: 'between', value: range }] }, p);
    expect(sql).toBe('r.created_at BETWEEN $1 AND $2');
    expect(p).toEqual(range);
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
