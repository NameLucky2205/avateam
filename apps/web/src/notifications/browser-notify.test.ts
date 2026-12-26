import { describe, expect, it } from 'vitest';
import type { Notification as BellItem } from '../api';
import {
  MAX_INDIVIDUAL, PREF_KEY, SHOWN_IDS_LIMIT, SHOWN_KEY,
  baselineOf, buildMessages, deliveryMode, pickNewForBrowser, readEnabledPref, readShownIds,
  rememberShown, writeEnabledPref, writeShownIds, type KeyValueStorage,
} from './browser-notify';

function item(id: number, over: Partial<BellItem> = {}): BellItem {
  return {
    id,
    type: 'assigned',
    text: `Вам поставили задачу: «Задача ${id}»`,
    recordId: 1000 + id,
    recordTitle: `Задача ${id}`,
    read: false,
    createdAt: '2026-10-16T10:00:00.000Z',
    ...over,
  };
}

function memoryStorage(init: Record<string, string> = {}): KeyValueStorage & { data: Record<string, string> } {
  const data = { ...init };
  return {
    data,
    getItem: (k) => (k in data ? data[k]! : null),
    setItem: (k, v) => { data[k] = String(v); },
  };
}

const throwingStorage: KeyValueStorage = {
  getItem: () => { throw new Error('SecurityError'); },
  setItem: () => { throw new Error('QuotaExceededError'); },
};

describe('baselineOf', () => {
  it('берёт наибольший id ответа', () => {
    expect(baselineOf([item(5), item(12), item(7)])).toBe(12);
  });

  it('пустой список — граница 0, всё последующее новое', () => {
    expect(baselineOf([])).toBe(0);
  });
});

describe('pickNewForBrowser', () => {
  it('до первого ответа ничего не показывает', () => {
    expect(pickNewForBrowser([item(10)], null, new Set())).toEqual([]);
  });

  it('не показывает пришедшее до загрузки страницы', () => {
    expect(pickNewForBrowser([item(9), item(10)], 10, new Set())).toEqual([]);
  });

  it('показывает новое непрочитанное назначение', () => {
    const picked = pickNewForBrowser([item(11), item(10)], 10, new Set());
    expect(picked.map((n) => n.id)).toEqual([11]);
  });

  it('пропускает прочитанные, уже показанные и чужие типы', () => {
    const items = [
      item(11, { read: true }),
      item(12),
      item(13, { type: 'email' }),
      item(14, { type: 'api_key' }),
      item(15),
    ];
    const picked = pickNewForBrowser(items, 10, new Set([12]));
    expect(picked.map((n) => n.id)).toEqual([15]);
  });

  it('показывает назначение, комментарий, упоминание и смену статуса задачи', () => {
    const events = ['assigned', 'comment', 'mention', 'status'].map((type, i) => item(11 + i, { type }));
    expect(pickNewForBrowser(events, 10, new Set()).map((n) => n.type)).toEqual(['assigned', 'comment', 'mention', 'status']);
  });

  it('возвращает от старых к новым, хотя сервер отдаёт свежие сверху', () => {
    const picked = pickNewForBrowser([item(14), item(12), item(13)], 10, new Set());
    expect(picked.map((n) => n.id)).toEqual([12, 13, 14]);
  });

  it('не меняет переданный массив', () => {
    const items = [item(14), item(12)];
    pickNewForBrowser(items, 10, new Set());
    expect(items.map((n) => n.id)).toEqual([14, 12]);
  });
});

describe('rememberShown', () => {
  it('дописывает новые в конец и не дублирует', () => {
    expect(rememberShown([1, 2, 3], [3, 4])).toEqual([1, 2, 3, 4]);
  });

  it('держит не больше limit последних', () => {
    expect(rememberShown([1, 2, 3], [4, 5], 3)).toEqual([3, 4, 5]);
  });

  it('по умолчанию предел — SHOWN_IDS_LIMIT', () => {
    const prev = Array.from({ length: SHOWN_IDS_LIMIT }, (_, i) => i + 1);
    const next = rememberShown(prev, [9999]);
    expect(next).toHaveLength(SHOWN_IDS_LIMIT);
    expect(next.at(-1)).toBe(9999);
    expect(next[0]).toBe(2);
  });

  it('не меняет исходный массив', () => {
    const prev = [1, 2];
    rememberShown(prev, [3]);
    expect(prev).toEqual([1, 2]);
  });
});

describe('хранилище показанных', () => {
  it('записывает и читает обратно', () => {
    const s = memoryStorage();
    writeShownIds(s, [5, 6]);
    expect(readShownIds(s)).toEqual([5, 6]);
  });

  it('мусор в хранилище — пустой список, а не падение', () => {
    expect(readShownIds(memoryStorage({ [SHOWN_KEY]: '{не json' }))).toEqual([]);
    expect(readShownIds(memoryStorage({ [SHOWN_KEY]: '{"a":1}' }))).toEqual([]);
    expect(readShownIds(memoryStorage({ [SHOWN_KEY]: '[1,"2",-3,4.5,null,7]' }))).toEqual([1, 7]);
  });

  it('недоступное хранилище не роняет ни чтение, ни запись', () => {
    expect(readShownIds(throwingStorage)).toEqual([]);
    expect(() => writeShownIds(throwingStorage, [1])).not.toThrow();
    expect(readShownIds(null)).toEqual([]);
  });

  it('пишет не больше SHOWN_IDS_LIMIT последних', () => {
    const s = memoryStorage();
    writeShownIds(s, Array.from({ length: SHOWN_IDS_LIMIT + 5 }, (_, i) => i + 1));
    const back = readShownIds(s);
    expect(back).toHaveLength(SHOWN_IDS_LIMIT);
    expect(back[0]).toBe(6);
  });
});

describe('настройка тумблера', () => {
  it('по умолчанию выключено', () => {
    expect(readEnabledPref(memoryStorage())).toBe(false);
  });

  it('сохраняет включение и выключение', () => {
    const s = memoryStorage();
    writeEnabledPref(s, true);
    expect(s.data[PREF_KEY]).toBe('1');
    expect(readEnabledPref(s)).toBe(true);
    writeEnabledPref(s, false);
    expect(readEnabledPref(s)).toBe(false);
  });

  it('недоступное хранилище — выключено, запись не падает', () => {
    expect(readEnabledPref(throwingStorage)).toBe(false);
    expect(() => writeEnabledPref(throwingStorage, true)).not.toThrow();
  });
});

describe('deliveryMode', () => {
  it('вкладка на виду и в фокусе — тост внутри страницы', () => {
    expect(deliveryMode({ visible: true, focused: true, permission: 'granted' })).toBe('toast');
  });

  it('вкладка в фоне — системное уведомление', () => {
    expect(deliveryMode({ visible: false, focused: false, permission: 'granted' })).toBe('system');
  });

  it('вкладка видна, но окно без фокуса (человек в другом приложении) — системное', () => {
    expect(deliveryMode({ visible: true, focused: false, permission: 'granted' })).toBe('system');
  });

  it('без разрешения браузера — только тост', () => {
    expect(deliveryMode({ visible: false, focused: false, permission: 'denied' })).toBe('toast');
    expect(deliveryMode({ visible: false, focused: false, permission: 'default' })).toBe('toast');
  });
});

describe('buildMessages', () => {
  it('заголовок — название задачи, текст — из уведомления, tag по id', () => {
    const [m] = buildMessages([item(42)]);
    expect(m).toEqual({
      tag: 'avateam-notification-42',
      title: 'Задача 42',
      body: 'Вам поставили задачу: «Задача 42»',
      recordId: 1042,
      ids: [42],
    });
  });

  it('без названия записи — понятный заголовок', () => {
    const [m] = buildMessages([item(1, { recordTitle: null })]);
    expect(m!.title).toBe('Новая задача');
    const [blank] = buildMessages([item(2, { recordTitle: '   ' })]);
    expect(blank!.title).toBe('Новая задача');
  });

  it('без названия записи различает комментарий, упоминание и смену статуса', () => {
    expect(buildMessages([item(1, { type: 'comment', recordTitle: null })])[0]!.title).toBe('Новый комментарий');
    expect(buildMessages([item(2, { type: 'mention', recordTitle: null })])[0]!.title).toBe('Вас упомянули');
    expect(buildMessages([item(3, { type: 'status', recordTitle: null })])[0]!.title).toBe('Изменение статуса задачи');
  });

  it('обрезает слишком длинный заголовок многоточием', () => {
    const [m] = buildMessages([item(1, { recordTitle: 'а'.repeat(500) })]);
    expect(m!.title.length).toBeLessThanOrEqual(120);
    expect(m!.title.endsWith('…')).toBe(true);
  });

  it(`больше ${MAX_INDIVIDUAL} — первые по одному, остальные одним итоговым`, () => {
    const items = [1, 2, 3, 4, 5, 6].map((id) => item(id));
    const msgs = buildMessages(items);
    expect(msgs).toHaveLength(MAX_INDIVIDUAL + 1);
    expect(msgs.slice(0, MAX_INDIVIDUAL).map((m) => m.ids)).toEqual([[1], [2], [3]]);
    const summary = msgs.at(-1)!;
    expect(summary.title).toBe('Ещё уведомлений: 3');
    expect(summary.recordId).toBeNull();
    expect(summary.ids).toEqual([4, 5, 6]);
    expect(summary.tag).toBe('avateam-notification-more-6');
  });

  it('пустой вход — пусто', () => {
    expect(buildMessages([])).toEqual([]);
  });
});
