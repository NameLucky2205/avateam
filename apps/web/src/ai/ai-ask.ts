// Чистая часть разговора с ассистентом (AiConversation.vue): история обмена
// «вопрос → ответ» как неизменяемые трансформации массива, без Vue и без сети —
// так её можно проверить юнит-тестом без браузера (тот же приём, что и в
// records/mention-suggest.ts).

import type { AiAction, AiRecordRef } from '../api';
import { t } from '@/i18n';

/** Один обмен в разговоре. */
export interface AskExchange {
  id: number;
  prompt: string;
  answer: string | null;
  error: string | null;
  loading: boolean;
  /**
   * Что ассистент предлагает сделать с данными. Пока человек не нажал —
   * не сделано ничего.
   */
  actions?: AiAction[];
  /** Записи, которых ассистент касался: ответ должен открываться в один клик. */
  references?: AiRecordRef[];
  /** Индексы уже выполненных действий: повторное нажатие создало бы дубль. */
  doneActions: number[];
  /** Почему не получилось выполнить действие (сообщение от сервера). */
  actionError: string | null;
}

/** Добавить в историю новый вопрос в состоянии «жду ответа». Не мутирует history. */
export function appendPending(history: readonly AskExchange[], id: number, prompt: string): AskExchange[] {
  return [...history, {
    id, prompt, answer: null, error: null, loading: true, doneActions: [], actionError: null,
  }];
}

/** Пометить обмен успешным ответом. Не мутирует history; чужие id не трогает. */
export function resolveExchange(
  history: readonly AskExchange[],
  id: number,
  answer: string,
  actions?: AiAction[],
  references?: AiRecordRef[],
): AskExchange[] {
  return history.map((ex) => (ex.id === id
    ? {
      ...ex,
      answer,
      error: null,
      loading: false,
      ...(actions && actions.length > 0 ? { actions } : {}),
      ...(references && references.length > 0 ? { references } : {}),
      doneActions: [],
      actionError: null,
    }
    : ex));
}

/** Пометить обмен ошибкой. Не мутирует history; чужие id не трогает. */
export function failExchange(history: readonly AskExchange[], id: number, error: string): AskExchange[] {
  return history.map((ex) => (ex.id === id ? { ...ex, answer: null, error, loading: false } : ex));
}

/** Отметить действие выполненным: второй раз его предлагать нельзя. */
export function markActionDone(history: readonly AskExchange[], id: number, index: number): AskExchange[] {
  return history.map((ex) => (ex.id === id
    ? { ...ex, doneActions: [...ex.doneActions, index], actionError: null }
    : ex));
}

/** Показать, почему действие не выполнилось: отказ прав, правило домена, сбой. */
export function markActionFailed(
  history: readonly AskExchange[],
  id: number,
  _index: number,
  error: string,
): AskExchange[] {
  return history.map((ex) => (ex.id === id ? { ...ex, actionError: error } : ex));
}

/** Восстановить историю разговора, сохранённого на сервере. */
export function exchangesFromHistory(
  messages: ReadonlyArray<{
    role: 'user' | 'assistant';
    content: string;
    actions?: AiAction[];
    references?: AiRecordRef[];
  }>,
): AskExchange[] {
  const out: AskExchange[] = [];
  let id = 1;
  for (const m of messages) {
    if (m.role === 'user') {
      out.push({
        id: id++, prompt: m.content, answer: null, error: null, loading: false,
        doneActions: [], actionError: null,
      });
      continue;
    }
    /*
     * Ответ без вопроса — не выдумка, а обычное дело: разговор мог начаться с
     * приветствия ассистента, а переписку могли подрезать по числу сообщений.
     */
    const last = out.at(-1);
    const extras = {
      ...(m.actions ? { actions: m.actions } : {}),
      ...(m.references ? { references: m.references } : {}),
    };
    if (last && last.answer === null) {
      out[out.length - 1] = { ...last, answer: m.content, ...extras };
    } else {
      out.push({
        id: id++, prompt: '', answer: m.content, error: null, loading: false,
        ...extras,
        doneActions: [], actionError: null,
      });
    }
  }
  // Старые сбои оставили в БД вопрос без ответа. Не показываем его как будто
  // ассистент всё ещё думает — человеку ясно, что попытка завершилась неудачно.
  return out.map((ex) => ex.prompt && ex.answer === null
    ? { ...ex, error: t('Ответ не получен. Задайте вопрос ещё раз.') }
    : ex);
}
