import { describe, it, expect } from 'vitest';
import { parseTextToolCalls } from '../src/ai/tool-calls.js';

/**
 * Шлюз не разбирает вызовы инструментов за нас — приходится самим.
 *
 * Проверено на боевом 14.09.2026: поле tool_calls у всех моделей (main,
 * instruct, analyst) всегда null, а сам вызов модель пишет текстом в content.
 * Форматов три, и зависят они от модели и от tool_choice:
 *
 *   main, auto      — <tool_call><function=имя><parameter=поле>значение
 *   instruct, auto  — <tool_call>{"name": …, "arguments": {…}}</tool_call>
 *   любая, required — [{"name": …, "parameters": {…}}] без всякой обёртки
 *
 * Пока это не разобрано, ассистент не может ни найти задачу, ни создать её:
 * он пересказывает человеку своё намерение и на том останавливается.
 */

describe('вызовы инструментов, пришедшие текстом', () => {
  it('разбирает разметку с параметрами — так отвечает main', () => {
    const raw = '<tool_call>\n<function=search_records>\n<parameter=query>\nтаск 60225\n</parameter>\n</function>\n</tool_call>';

    expect(parseTextToolCalls(raw).calls).toEqual([
      { name: 'search_records', arguments: { query: 'таск 60225' } },
    ]);
  });

  it('разбирает несколько параметров подряд', () => {
    const raw = [
      '<tool_call><function=create_record>',
      '<parameter=objectTypeKey>task</parameter>',
      '<parameter=title>Починить панель</parameter>',
      '</function></tool_call>',
    ].join('\n');

    expect(parseTextToolCalls(raw).calls).toEqual([
      { name: 'create_record', arguments: { objectTypeKey: 'task', title: 'Починить панель' } },
    ]);
  });

  it('разбирает JSON внутри обёртки — так отвечает instruct', () => {
    const raw = '<tool_call>\n{"name": "search_records", "arguments": {"query": "60225"}}\n</tool_call>';

    expect(parseTextToolCalls(raw).calls).toEqual([
      { name: 'search_records', arguments: { query: '60225' } },
    ]);
  });

  /*
   * При tool_choice: required обёртки нет вовсе, а поле аргументов называется
   * parameters. Это тот же вызов, и разбирать его надо так же.
   */
  it('разбирает голый JSON-массив вызовов', () => {
    const raw = '[\n  {\n    "name": "search_records",\n    "parameters": {\n      "query": "60225"\n    }\n  }\n]';

    expect(parseTextToolCalls(raw).calls).toEqual([
      { name: 'search_records', arguments: { query: '60225' } },
    ]);
  });

  it('берёт все вызовы, если модель попросила несколько', () => {
    const raw = [
      '<tool_call>{"name": "get_record", "arguments": {"id": 60225}}</tool_call>',
      '<tool_call>{"name": "list_users", "arguments": {}}</tool_call>',
    ].join('\n');

    expect(parseTextToolCalls(raw).calls.map((c) => c.name)).toEqual(['get_record', 'list_users']);
  });

  /*
   * Текст вокруг вызова — это черновик мысли, а не ответ человеку: показывать
   * «сейчас я вызову search_records» незачем. Оставшееся отдаём отдельно, и
   * решает уже вызывающий.
   */
  it('отделяет текст от вызова', () => {
    const raw = 'Сейчас поищу.\n<tool_call>{"name": "search_records", "arguments": {"query": "акт"}}</tool_call>\nСекунду.';

    const parsed = parseTextToolCalls(raw);

    expect(parsed.calls).toHaveLength(1);
    expect(parsed.text).toBe('Сейчас поищу.\nСекунду.');
  });

  it('обычный ответ оставляет как есть и вызовов не находит', () => {
    const raw = 'В проекте platform 42 задачи.';

    expect(parseTextToolCalls(raw)).toEqual({ calls: [], text: raw });
  });

  /*
   * Модель может оборваться на середине вызова или сочинить не-JSON. Это не
   * повод падать: считаем, что вызова не было, и отдаём текст как есть —
   * человек хотя бы увидит ответ.
   */
  it('битую разметку пропускает, не роняя разбор', () => {
    const raw = '<tool_call>{"name": "search_records", "arguments": {"query"';

    expect(parseTextToolCalls(raw).calls).toEqual([]);
  });

  it('вызов без имени игнорирует', () => {
    const raw = '<tool_call>{"arguments": {"query": "60225"}}</tool_call>';

    expect(parseTextToolCalls(raw).calls).toEqual([]);
  });

  it('массив без вызовов инструментов не считает вызовом', () => {
    const raw = '[{"тема": "отчёт"}, {"тема": "план"}]';

    expect(parseTextToolCalls(raw).calls).toEqual([]);
  });

  /*
   * JSON-аргументы иногда приезжают строкой — так их кладут и настоящие
   * провайдеры function-calling. Разворачиваем, иначе инструмент получит
   * строку вместо полей.
   */
  it('разворачивает аргументы, присланные строкой', () => {
    const raw = '<tool_call>{"name": "get_record", "arguments": "{\\"id\\": 7}"}</tool_call>';

    expect(parseTextToolCalls(raw).calls).toEqual([{ name: 'get_record', arguments: { id: 7 } }]);
  });

  it('пустой ввод не ломает разбор', () => {
    expect(parseTextToolCalls('')).toEqual({ calls: [], text: '' });
  });
});
