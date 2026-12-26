import { describe, expect, it } from 'vitest';
import {
  assertNoHiddenFields,
  hiddenKeysOf,
  normalizeFieldRule,
  redactFeedActions,
  visibleDataSql,
  visibleFieldChanges,
  withoutHiddenFields,
  type FieldRuleMap,
} from './permissions.js';
import { filterDataKeys, sortDataKeys, withoutHiddenSort } from './filter.js';
import { reportFieldKeys, type ReportConfig } from './reports.js';

// Чистая логика прав на поля (жучки QA №235–237 от 19.10.2026). База не нужна.

const HIDDEN = new Set(['interest']);

describe('normalizeFieldRule: без просмотра нет правки (№237)', () => {
  it('Просмотр выкл / Ред. вкл → правка снимается', () => {
    expect(normalizeFieldRule(false, true)).toEqual({ canView: false, canEdit: false });
  });
  it('прочие сочетания не меняются', () => {
    expect(normalizeFieldRule(true, true)).toEqual({ canView: true, canEdit: true });
    expect(normalizeFieldRule(true, false)).toEqual({ canView: true, canEdit: false });
    expect(normalizeFieldRule(false, false)).toEqual({ canView: false, canEdit: false });
  });
});

describe('hiddenKeysOf / assertNoHiddenFields', () => {
  it('скрытые — только поля с can_view=false', () => {
    const rules: FieldRuleMap = new Map([
      ['interest', { canView: false, canEdit: false }],
      ['amount', { canView: true, canEdit: false }],
    ]);
    expect([...hiddenKeysOf(rules)]).toEqual(['interest']);
  });
  it('ссылка на скрытое поле → 403, на видимое — без ошибки', () => {
    expect(() => assertNoHiddenFields(['amount'], HIDDEN)).not.toThrow();
    let status: number | undefined;
    try { assertNoHiddenFields(['amount', 'interest'], HIDDEN); } catch (e) { status = (e as { status?: number }).status; }
    expect(status).toBe(403);
  });
});

describe('withoutHiddenFields: метамодель без скрытых полей (№237)', () => {
  it('убирает скрытое поле и не трогает исходник', () => {
    const ot = { key: 'deal', fields: [{ key: 'amount' }, { key: 'interest' }] };
    const out = withoutHiddenFields(ot, HIDDEN);
    expect(out.fields.map((f) => f.key)).toEqual(['amount']);
    expect(ot.fields).toHaveLength(2);
  });
});

describe('лента и история без скрытых полей (№235)', () => {
  const both = {
    id: 1, type: 'field_change',
    payload: { changes: [
      { key: 'interest', label: 'Интерес', old: 'QAHIDDENVAL777', new: 'QAHIDDENVAL888' },
      { key: 'amount', label: 'Сумма', old: '1', new: '2' },
    ] },
  };
  const onlyHidden = {
    id: 2, type: 'field_change',
    payload: { changes: [{ key: 'interest', label: 'Интерес', old: 'A', new: 'B' }] },
  };
  const comment = { id: 3, type: 'comment', payload: { changes: [{ key: 'interest' }] } };

  it('действие только со скрытым полем исчезает, смешанное — без скрытого изменения', () => {
    const out = redactFeedActions([both, onlyHidden, comment], HIDDEN);
    expect(out.map((a) => a.id)).toEqual([1, 3]);
    expect(JSON.stringify(out)).not.toContain('QAHIDDENVAL');
    expect((out[0]!.payload as { changes: unknown[] }).changes).toHaveLength(1);
    // исходник не мутирован
    expect(both.payload.changes).toHaveLength(2);
  });

  it('без скрытых полей лента не меняется', () => {
    expect(redactFeedActions([both, onlyHidden], new Set())).toEqual([both, onlyHidden]);
  });

  it('visibleFieldChanges терпит мусор', () => {
    expect(visibleFieldChanges(null, HIDDEN)).toEqual([]);
    expect(visibleFieldChanges([{ key: 'amount' }, { key: 'interest' }], HIDDEN)).toEqual([{ key: 'amount' }]);
  });
});

describe('visibleDataSql', () => {
  it('owner/admin — выражение как есть', () => {
    expect(visibleDataSql('admin', 'r.object_type_id', 'estimate', "r.data->>'estimate'")).toBe("r.data->>'estimate'");
  });
  it('member — NULL для скрытого поля типа строки', () => {
    const sql = visibleDataSql('member', 'r.object_type_id', 'estimate', "r.data->>'estimate'");
    expect(sql).toContain("fp.field_key = 'estimate'");
    expect(sql).toContain('THEN NULL');
  });
  it('ключ не из кода — отказ, а не SQL', () => {
    expect(() => visibleDataSql('member', 'r.object_type_id', "x'; DROP", 'r.data')).toThrow();
  });
});

describe('ключи data-полей в фильтре, сортировке и отчёте (№236)', () => {
  it('filterDataKeys обходит вложенные группы', () => {
    const filter = {
      logic: 'AND',
      items: [
        { field: 'title', op: 'contains', value: 'x' },
        { logic: 'OR', items: [{ field: 'data.interest', op: 'eq', value: 'A' }, { field: 'data.amount', op: 'gt', value: 1 }] },
      ],
    };
    expect(filterDataKeys(filter).sort()).toEqual(['amount', 'interest']);
    expect(filterDataKeys(null)).toEqual([]);
  });

  it('не подтягивает шестой критерий вместо скрытого в проверенной пятёрке', () => {
    const visible = ['id', 'title', 'createdAt', 'dueAt'].map((field) => ({ field }));
    const sort = [{ field: 'data.interest' }, ...visible, { field: 'data.closed_result' }];
    expect(sortDataKeys(sort)).toEqual(['interest']);
    expect(withoutHiddenSort(sort, HIDDEN)).toEqual(visible);
  });

  it('sortDataKeys и withoutHiddenSort', () => {
    const sort = [{ field: 'data.interest', dir: 'asc' }, { field: 'title' }];
    expect(sortDataKeys(sort)).toEqual(['interest']);
    expect(withoutHiddenSort(sort, HIDDEN)).toEqual([{ field: 'title' }]);
  });

  it('reportFieldKeys: измерения, метрика и фильтр', () => {
    const config: ReportConfig = {
      objectTypeKey: 'deal',
      dimension: { kind: 'field', fieldKey: 'interest' },
      dimension2: { kind: 'status' },
      metric: { kind: 'sum', fieldKey: 'amount' },
      chartType: 'bar',
      filter: { logic: 'AND', items: [{ field: 'data.source', op: 'eq', value: 'x' }] },
    };
    expect(reportFieldKeys(config).sort()).toEqual(['amount', 'interest', 'source']);
    expect(reportFieldKeys({ ...config, dimension: { kind: 'status' }, metric: { kind: 'count', fieldKey: 'amount' }, filter: undefined }))
      .toEqual([]);
  });
});
