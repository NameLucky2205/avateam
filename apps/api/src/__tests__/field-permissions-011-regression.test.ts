// Регрессионные проверки прав на поля (Milestone 0.1.1: GitLab #78, #79, #80)
// после разбиения records.ts / server.ts на модули. База замокана.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  tx: vi.fn(),
  accountId: vi.fn().mockResolvedValue(1),
}));

vi.mock('../db.js', () => ({
  pool: { query: mocks.query },
  tx: mocks.tx,
}));

vi.mock('../metamodel.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../metamodel.js')>();
  return { ...actual, accountId: mocks.accountId };
});

import {
  applyFieldViewRules,
  assertCanEditFields,
  assertFieldsViewable,
  normalizeFieldRule,
  redactFeedActions,
  withoutHiddenFields,
  type FieldRuleMap,
} from '../permissions.js';
import { feedActionsSql } from '../records/feed.js';
import { filterDataKeys, withoutHiddenSort } from '../filter.js';

const DEAL_OT_ID = 7;

beforeEach(() => {
  mocks.query.mockReset();
  mocks.tx.mockReset();
  mocks.accountId.mockResolvedValue(1);
});

describe('#78: скрытые поля не утекают в ленту и историю записи', () => {
  const HIDDEN = new Set(['margin', 'interest']);

  it('redactFeedActions удаляет правки только скрытых полей и вырезает скрытые ключи из смешанных правок', () => {
    const mixed = {
      id: 10,
      type: 'field_change',
      payload: {
        changes: [
          { key: 'margin', label: 'Маржа', old: '15%', new: '35%' },
          { key: 'amount', label: 'Сумма', old: '1000', new: '2000' },
          { key: 'interest', label: 'Интерес', old: 'SECRET_OLD', new: 'SECRET_NEW' },
        ],
      },
    };
    const hiddenOnly = {
      id: 11,
      type: 'field_change',
      payload: {
        changes: [{ key: 'margin', label: 'Маржа', old: '35%', new: '40%' }],
      },
    };
    const comment = {
      id: 12,
      type: 'comment',
      text: 'Созвонились с клиентом',
      payload: { changes: [{ key: 'margin' }] },
    };

    const result = redactFeedActions([mixed, hiddenOnly, comment], HIDDEN);

    expect(result.map((a) => a.id)).toEqual([10, 12]);
    expect(result[0]!.payload.changes).toEqual([
      { key: 'amount', label: 'Сумма', old: '1000', new: '2000' },
    ]);
    expect(JSON.stringify(result)).not.toContain('SECRET_');
    expect(JSON.stringify(result)).not.toContain('Маржа');
    // Иммутабельность: исходное действие не изменено
    expect(mixed.payload.changes).toHaveLength(3);
  });

  it('redactFeedActions при пустом списке скрытых полей возвращает копию без изменений', () => {
    const actions = [
      { id: 1, type: 'field_change', payload: { changes: [{ key: 'margin', old: 1, new: 2 }] } },
    ];
    const result = redactFeedActions(actions, new Set());
    expect(result).toEqual(actions);
    expect(result).not.toBe(actions);
  });

  it('feedActionsSql отсекает правки только скрытых полей прямо в SQL-условии', () => {
    const params: unknown[] = [100];
    const sql = feedActionsSql({ userId: 5, role: 'member', isStaff: true }, HIDDEN, params);
    expect(sql).toContain("type = 'field_change'");
    expect(sql).toContain("COALESCE(ch->>'key', '') = ANY($2::text[])");
    expect(params[1]).toEqual(['margin', 'interest']);
  });
});

describe('#79: скрытые поля отклоняются с 403 в фильтрах/отчётах и вырезаются из схемы типа', () => {
  it('assertFieldsViewable отклоняет обращение member к скрытому полю типа со статусом 403', async () => {
    mocks.query.mockResolvedValueOnce({
      rows: [
        { fieldKey: 'margin', canView: false, canEdit: false },
        { fieldKey: 'amount', canView: true, canEdit: true },
      ],
    });

    await expect(assertFieldsViewable(DEAL_OT_ID, 'member', ['amount', 'margin']))
      .rejects.toMatchObject({ status: 403 });
  });

  it('assertFieldsViewable в кросс-типовом режиме (objectType=null) блокирует поле, скрытое в любом типе', async () => {
    mocks.query.mockResolvedValueOnce({
      rows: [{ fieldKey: 'margin' }],
    });

    await expect(assertFieldsViewable(null, 'member', ['margin']))
      .rejects.toMatchObject({ status: 403 });
  });

  it('assertFieldsViewable пропускает видимые поля для member и любые поля для admin/owner', async () => {
    mocks.query.mockResolvedValueOnce({
      rows: [{ fieldKey: 'margin', canView: false, canEdit: false }],
    });
    await expect(assertFieldsViewable(DEAL_OT_ID, 'member', ['amount'])).resolves.toBeUndefined();

    // admin и owner не ходят за ограничениями и всегда проходят
    await expect(assertFieldsViewable(DEAL_OT_ID, 'admin', ['margin'])).resolves.toBeUndefined();
    await expect(assertFieldsViewable(DEAL_OT_ID, 'owner', ['margin'])).resolves.toBeUndefined();
    expect(mocks.query).toHaveBeenCalledTimes(1);
  });

  it('withoutHiddenFields убирает скрытые поля из описания типа объекта и не мутирует исходник', () => {
    const objectType = {
      id: DEAL_OT_ID,
      key: 'deal',
      name: 'Сделка',
      fields: [
        { key: 'amount', name: 'Сумма' },
        { key: 'margin', name: 'Маржа' },
        { key: 'source', name: 'Источник' },
      ],
    };

    const visible = withoutHiddenFields(objectType, new Set(['margin']));
    expect(visible.fields.map((f) => f.key)).toEqual(['amount', 'source']);
    expect(objectType.fields).toHaveLength(3);
  });

  it('applyFieldViewRules, filterDataKeys и withoutHiddenSort согласованно защищают списки', () => {
    const rules: FieldRuleMap = new Map([
      ['margin', { canView: false, canEdit: false }],
      ['amount', { canView: true, canEdit: false }],
    ]);
    const raw = { amount: 1500, margin: '42%', source: 'site' };
    const safe = applyFieldViewRules(rules, raw);
    expect(safe).toEqual({ amount: 1500, source: 'site' });
    expect(raw.margin).toBe('42%');

    const keys = filterDataKeys({
      logic: 'AND',
      items: [{ field: 'data.margin', op: 'eq', value: '42%' }, { field: 'data.amount', op: 'gt', value: 0 }],
    });
    expect(keys).toEqual(['margin', 'amount']);
    expect(withoutHiddenSort([{ field: 'data.margin', dir: 'desc' }, { field: 'title' }], new Set(['margin'])))
      .toEqual([{ field: 'title' }]);
  });
});

describe('#80: view=false принудительно снимает edit, а запись защищённого поля даёт 403', () => {
  it('normalizeFieldRule принудительно сбрасывает canEdit при canView=false', () => {
    expect(normalizeFieldRule(false, true)).toEqual({ canView: false, canEdit: false });
    expect(normalizeFieldRule(false, false)).toEqual({ canView: false, canEdit: false });
    expect(normalizeFieldRule(true, false)).toEqual({ canView: true, canEdit: false });
    expect(normalizeFieldRule(true, true)).toEqual({ canView: true, canEdit: true });
  });

  it('assertCanEditFields отвечает 403 при записи в read-only поле', async () => {
    mocks.query.mockResolvedValueOnce({
      rows: [{ fieldKey: 'amount', canView: true, canEdit: false }],
    });

    await expect(assertCanEditFields(DEAL_OT_ID, 'member', ['amount']))
      .rejects.toMatchObject({ status: 403 });
  });

  it('assertCanEditFields отвечает 403 при записи в скрытое поле даже при устаревшей строке canView=false, canEdit=true', async () => {
    mocks.query.mockResolvedValueOnce({
      rows: [{ fieldKey: 'margin', canView: false, canEdit: true }],
    });

    await expect(assertCanEditFields(DEAL_OT_ID, 'member', ['margin']))
      .rejects.toMatchObject({ status: 403 });
  });

  it('assertCanEditFields разрешает запись в редактируемые поля для member и любые поля для admin/owner', async () => {
    mocks.query.mockResolvedValueOnce({
      rows: [
        { fieldKey: 'margin', canView: false, canEdit: false },
        { fieldKey: 'amount', canView: true, canEdit: true },
      ],
    });
    await expect(assertCanEditFields(DEAL_OT_ID, 'member', ['amount', 'source'])).resolves.toBeUndefined();

    await expect(assertCanEditFields(DEAL_OT_ID, 'admin', ['margin'])).resolves.toBeUndefined();
    await expect(assertCanEditFields(DEAL_OT_ID, 'owner', ['margin'])).resolves.toBeUndefined();
    expect(mocks.query).toHaveBeenCalledTimes(1);
  });
});
