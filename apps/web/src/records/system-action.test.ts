// Служебные строки ленты: что именно они говорят человеку.
//
// Лента показывала пустые карточки на `system` и `field_change` и «сменил
// статус» без самого статуса — по такой истории нельзя понять, что произошло.
import { describe, test, expect } from 'vitest';
import { isSystemAction, mergedFromId, systemActionText, type RecordAction, type SystemActionNaming } from './record-detail';

const naming: SystemActionNaming = {
  status: (id, key) => {
    const list = [
      { id: 1, key: 'new', name: 'Новая' },
      { id: 4, key: 'done', name: 'Выполнена' },
    ];
    return list.find((s) => (id != null && s.id === id) || (key != null && s.key === key))?.name ?? null;
  },
  field: (key) => (key === 'sla' ? 'Срок реакции' : key),
};

const action = (over: Partial<RecordAction>): RecordAction => ({
  id: 1, type: 'system', direction: null, channel: null, text: null,
  payload: null, authorId: 158, createdAt: '2026-09-08T17:11:00.000Z', ...over,
});

describe('isSystemAction', () => {
  test('служебными считаются статус, поле и системная отметка', () => {
    for (const type of ['status_change', 'status_changed', 'field_change', 'system']) {
      expect(isSystemAction(action({ type }))).toBe(true);
    }
  });

  test('комментарий и письмо служебными не считаются', () => {
    expect(isSystemAction(action({ type: 'comment' }))).toBe(false);
    expect(isSystemAction(action({ type: 'email' }))).toBe(false);
  });
});

describe('systemActionText', () => {
  test('смена статуса называет оба статуса, даже если в payload только id', () => {
    const a = action({ type: 'status_change', payload: { from: 1, to: 4, fromKey: 'new' } });
    expect(systemActionText(a, naming)).toBe('сменил статус: Новая → Выполнена');
  });

  test('неизвестное начало не мешает показать, куда перевели', () => {
    const a = action({ type: 'status_change', payload: { to: 4 } });
    expect(systemActionText(a, naming)).toBe('перевёл в «Выполнена»');
  });

  test('без узнаваемых статусов остаётся честное «сменил статус»', () => {
    expect(systemActionText(action({ type: 'status_change', payload: {} }), naming)).toBe('сменил статус');
  });

  test('изменение полей перечисляет их человеческие имена', () => {
    const a = action({ type: 'field_change', payload: { changes: [{ key: 'dueAt' }, { key: 'sla' }] } });
    expect(systemActionText(a, naming)).toBe('изменил поля: Срок, Срок реакции');
  });

  test('срок, взятый из спринта, назван источником (№60681)', () => {
    const a = action({
      type: 'field_change',
      payload: { changes: [{
        key: 'dueAt', label: 'Срок', old: null, new: '2026-10-31T20:59:00.000Z', note: 'взят из спринта «Октябрь»',
      }] },
    });
    const text = systemActionText(a, naming);
    expect(text).toMatch(/^изменил поле «Срок»: — → .*2026 \(взят из спринта «Октябрь»\)$/);
  });

  test('служебные ключи метамодели не засоряют строку, но считаются', () => {
    const a = action({
      type: 'field_change',
      payload: { changes: [{ key: 'tags' }, { key: '_auditKey' }, { key: '_auditZones' }] },
    });
    expect(systemActionText(a, naming)).toBe('изменил поля: Метки и ещё 2');
  });

  test('когда изменились только служебные поля, так и написано', () => {
    const a = action({ type: 'field_change', payload: { changes: [{ key: '_backlogId' }] } });
    expect(systemActionText(a, naming)).toBe('изменил служебные поля (1)');
  });

  test('перенос на доске назван переносом, а не «служебным действием»', () => {
    const a = action({ type: 'system', payload: { kind: 'column_move', boardId: 104, columnId: 433 } });
    expect(systemActionText(a, naming)).toBe('перенёс карточку на доске');
  });

  test('готовый текст с сервера главнее вычисленного', () => {
    const a = action({ type: 'status_change', text: 'вернул из архива', payload: { to: 4 } });
    expect(systemActionText(a, naming)).toBe('вернул из архива');
  });
});

describe('изменение одного поля — со значениями (жучок №103)', () => {
  test('приоритет подписан словом, а не числом', () => {
    const a = action({ type: 'field_change', payload: { changes: [{ key: 'priority', label: 'priority', old: null, new: 1 }] } });
    expect(systemActionText(a, naming)).toBe('изменил поле «Приоритет»: — → Высокий');
  });
  test('сложное значение не выводится — только имя поля', () => {
    const a = action({ type: 'field_change', payload: { changes: [{ key: 'sla', old: null, new: { minutes: 5 } }] } });
    expect(systemActionText(a, naming)).toBe('изменил поля: Срок реакции');
  });
});

describe('имя поля без метамодели (жучок №116, п. 1)', () => {
  const bare: SystemActionNaming = { status: () => null, field: (key) => key };

  test('берёт подпись из самого изменения, а не служебный ключ', () => {
    const a = action({
      type: 'field_change',
      payload: { changes: [{ key: 'polzovateli', label: 'Пользователи', old: null, new: 'Антон' }] },
    });
    expect(systemActionText(a, bare)).toBe('изменил поле «Пользователи»: — → Антон');
  });

  test('имя из метамодели главнее подписи из payload', () => {
    const a = action({ type: 'field_change', payload: { changes: [{ key: 'sla', label: 'sla' }, { key: 'x', label: 'Икс' }] } });
    expect(systemActionText(a, naming)).toBe('изменил поля: Срок реакции, Икс');
  });
});

describe('чек-лист в ленте (жучок №178)', () => {
  test('пунктами, а не «[object Object]»', () => {
    const a = action({
      type: 'field_change',
      payload: { changes: [{ key: 'checklist', old: [{ text: 'А', done: false }], new: [{ text: 'А', done: true }, { text: 'Б', done: false }] }] },
    });
    expect(systemActionText(a, naming)).toBe('чек-лист: отмечен пункт «А»; добавлен пункт «Б»');
  });
});

// GitLab #99: после объединения история источника в ленте цели помечена «из #N».
describe('mergedFromId', () => {
  test('номер источника из payload.mergedFrom', () => {
    expect(mergedFromId(action({ payload: { mergedFrom: 60800, kind: 'status_change' } }))).toBe(60800);
  });
  test('своё действие и мусор — без пометки', () => {
    expect(mergedFromId(action({ payload: null }))).toBeNull();
    expect(mergedFromId(action({ payload: { mergedFrom: '60800' } }))).toBeNull();
    expect(mergedFromId(action({ payload: { mergedFrom: 0 } }))).toBeNull();
  });
});
