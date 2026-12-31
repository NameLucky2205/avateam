import { describe, it, expect } from 'vitest';
import {
  appendPending, resolveExchange, failExchange, markActionDone, markActionFailed, exchangesFromHistory,
  type AskExchange,
} from './ai-ask';

// TASK-73: панель AI Ask (api.aiChat) — состояния загрузки/ошибки как чистые
// трансформации истории. Проверяем именно их: неизменяемость (исходный массив
// не трогается) и корректный переход между loading/answer/error.

describe('appendPending', () => {
  it('добавляет новый обмен в состоянии loading без answer/error', () => {
    const result = appendPending([], 1, 'Какие задачи просрочены?');
    expect(result).toEqual([
      { id: 1, prompt: 'Какие задачи просрочены?', answer: null, error: null, loading: true, doneActions: [], actionError: null },
    ]);
  });

  it('не мутирует исходный массив (иммутабельность)', () => {
    const before: AskExchange[] = [{ id: 1, prompt: 'a', answer: 'x', error: null, loading: false, doneActions: [], actionError: null }];
    const snapshot = [...before];
    appendPending(before, 2, 'b');
    expect(before).toEqual(snapshot);
  });
});

describe('resolveExchange', () => {
  it('проставляет answer и снимает loading только у своей записи', () => {
    const history: AskExchange[] = [
      { id: 1, prompt: 'первый', answer: null, error: null, loading: true, doneActions: [], actionError: null },
      { id: 2, prompt: 'второй', answer: null, error: null, loading: true, doneActions: [], actionError: null },
    ];
    const result = resolveExchange(history, 1, 'Ответ на первый');
    expect(result[0]).toEqual({ id: 1, prompt: 'первый', answer: 'Ответ на первый', error: null, loading: false, doneActions: [], actionError: null });
    // Чужая запись не тронута — тот же объект по значению, что и был.
    expect(result[1]).toEqual(history[1]);
  });

  it('сбрасывает error, если запись до этого была ошибочной (повторный успешный запрос)', () => {
    const history: AskExchange[] = [{ id: 1, prompt: 'q', answer: null, error: 'сеть упала', loading: true, doneActions: [], actionError: null }];
    const result = resolveExchange(history, 1, 'Теперь получилось');
    expect(result[0]).toEqual({ id: 1, prompt: 'q', answer: 'Теперь получилось', error: null, loading: false, doneActions: [], actionError: null });
  });

  it('не мутирует исходный массив', () => {
    const history: AskExchange[] = [{ id: 1, prompt: 'q', answer: null, error: null, loading: true, doneActions: [], actionError: null }];
    const snapshot = structuredClone(history);
    resolveExchange(history, 1, 'ответ');
    expect(history).toEqual(snapshot);
  });
});

describe('failExchange', () => {
  it('проставляет error и снимает loading, answer остаётся null', () => {
    const history: AskExchange[] = [{ id: 1, prompt: 'q', answer: null, error: null, loading: true, doneActions: [], actionError: null }];
    const result = failExchange(history, 1, 'HTTP 403: Недостаточно прав');
    expect(result[0]).toEqual({ id: 1, prompt: 'q', answer: null, error: 'HTTP 403: Недостаточно прав', loading: false, doneActions: [], actionError: null });
  });

  it('не задевает записи с другим id', () => {
    const history: AskExchange[] = [
      { id: 1, prompt: 'a', answer: 'уже готово', error: null, loading: false, doneActions: [], actionError: null },
      { id: 2, prompt: 'b', answer: null, error: null, loading: true, doneActions: [], actionError: null },
    ];
    const result = failExchange(history, 2, 'таймаут');
    expect(result[0]).toEqual(history[0]);
    expect(result[1]!.error).toBe('таймаут');
  });
});

describe('восстановление старых разговоров', () => {
  it('помечает вопрос без ответа как неудачную попытку', () => {
    const history = exchangesFromHistory([{ role: 'user', content: 'Сколько досок?' }]);
    expect(history[0]?.loading).toBe(false);
    expect(history[0]?.error).toContain('Ответ не получен');
  });
});

/**
 * Предложенные действия живут в том же обмене, что и ответ.
 *
 * Ассистент не меняет данные молча: «создай задачу» возвращается карточкой с
 * кнопкой. Пока человек её не нажал — ничего не произошло; нажал — карточка
 * должна показать, что сделано, и не дать нажать второй раз (иначе задача
 * создастся дважды).
 */
describe('действия в обмене', () => {
  const action = { tool: 'create_record', title: 'Создать запись «Проверить»', args: {} };

  it('ответ может принести действия на подтверждение', () => {
    const history = appendPending([], 1, 'Создай задачу');

    const result = resolveExchange(history, 1, 'Проверьте и подтвердите:', [action]);

    expect(result[0]?.actions).toEqual([action]);
    expect(result[0]?.doneActions).toEqual([]);
  });

  it('выполненное действие отмечается и повторно не предлагается', () => {
    const history = resolveExchange(appendPending([], 1, 'Создай задачу'), 1, 'Подтвердите:', [action]);

    const result = markActionDone(history, 1, 0);

    expect(result[0]?.doneActions).toEqual([0]);
  });

  it('отметка о выполнении не трогает соседние обмены и исходный массив', () => {
    const first = resolveExchange(appendPending([], 1, 'Первый'), 1, 'Ответ', [action]);
    const both = resolveExchange(appendPending(first, 2, 'Второй'), 2, 'Ответ', [action]);
    const snapshot = JSON.parse(JSON.stringify(both));

    const result = markActionDone(both, 2, 0);

    expect(result[0]?.doneActions).toEqual([]);
    expect(both).toEqual(snapshot);
  });

  it('ошибка действия видна в обмене', () => {
    const history = resolveExchange(appendPending([], 1, 'Создай'), 1, 'Подтвердите:', [action]);

    const result = markActionFailed(history, 1, 0, 'У задачи должен быть исполнитель');

    expect(result[0]?.actionError).toBe('У задачи должен быть исполнитель');
    expect(result[0]?.doneActions).toEqual([]);
  });

  it('сохраняет piiRedactedCount только при положительном значении', () => {
    const withPii = resolveExchange(appendPending([], 1, 'Контакты?'), 1, 'Ответ', undefined, undefined, 2);
    expect(withPii[0]?.piiRedactedCount).toBe(2);

    const zeroPii = resolveExchange(appendPending([], 2, 'Статус?'), 2, 'Ответ', undefined, undefined, 0);
    expect(zeroPii[0]?.piiRedactedCount).toBeUndefined();

    const fromHistory = exchangesFromHistory([
      { id: 10, role: 'user', content: 'Вопрос' },
      { id: 11, role: 'assistant', content: 'Ответ', piiRedactedCount: 4 },
    ]);
    expect(fromHistory[0]?.piiRedactedCount).toBe(4);
    expect(fromHistory[0]?.messageId).toBe(11);
  });

  it('восстанавливает doneActions из action.executed === true после перезагрузки истории (AI-01)', () => {
    const fromHistory = exchangesFromHistory([
      { id: 20, role: 'user', content: 'Сделай два действия' },
      {
        id: 21,
        role: 'assistant',
        content: 'Подтвердите:',
        actions: [
          { tool: 'add_comment', title: 'Комментарий 1', args: {}, executed: true },
          { tool: 'add_comment', title: 'Комментарий 2', args: {} },
        ],
      },
    ]);
    expect(fromHistory[0]?.messageId).toBe(21);
    expect(fromHistory[0]?.doneActions).toEqual([0]);
  });
});
