// Правила оформления записей для агентов.
//
// Агент через MCP заводил задачу с одним заголовком: ни описания, ни срока, ни
// приоритета — карточка 60180 «A1: вебхук-триггеры…» с `data = {"_dev": true}`
// и пустой страницей. Причина не в лени модели: правила жили в голове у людей,
// агенту их никто не передавал, а инструмента для описания не было вовсе.
//
// Здесь проверяются чистые функции: текст правил по умолчанию, слияние с
// настройкой аккаунта и подсчёт незаполненного. База не нужна — чтение
// настройки проверяется на живой базе (см. CLAUDE.md).
import { describe, it, expect } from 'vitest';

import {
  DEFAULT_AGENT_RULES,
  MAX_RULES_LEN,
  mergeAgentRules,
  formattingTodo,
} from '../mcp/agent-rules.js';

describe('правила по умолчанию', () => {
  it('описывают обязательную структуру описания', () => {
    for (const part of ['Шаги', 'Ожидалось', 'Фактически', 'Улики', 'Источник']) {
      expect(DEFAULT_AGENT_RULES).toContain(part);
    }
  });

  it('называют поля записи, которые агент обязан заполнить', () => {
    expect(DEFAULT_AGENT_RULES).toContain('priority');
    expect(DEFAULT_AGENT_RULES).toContain('tags');
    expect(DEFAULT_AGENT_RULES).toContain('set_page');
  });

  it('требуют положить задачу на доску, а не оставить её вне разметки', () => {
    expect(DEFAULT_AGENT_RULES).toContain('place_on_board');
    expect(DEFAULT_AGENT_RULES).toContain('list_boards');
  });

  it('предупреждают: взял в работу без исполнителя — стал исполнителем, и в «Разработке»', () => {
    expect(DEFAULT_AGENT_RULES).toMatch(/ВЗЯЛ В РАБОТУ — СТАЛ ИСПОЛНИТЕЛЕМ[\s\S]*в «Разработке» тоже/);
  });
});

describe('слияние с настройкой аккаунта', () => {
  it('без настройки отдаёт текст по умолчанию и считается включённым', () => {
    const rules = mergeAgentRules(null);
    expect(rules.enabled).toBe(true);
    expect(rules.text).toBe(DEFAULT_AGENT_RULES);
    expect(rules.updatedAt).toBeNull();
  });

  it('сохранённый текст перекрывает умолчание', () => {
    const rules = mergeAgentRules({ enabled: true, text: 'Свои правила', updatedAt: '2026-09-12T00:00:00.000Z' });
    expect(rules.text).toBe('Свои правила');
    expect(rules.updatedAt).toBe('2026-09-12T00:00:00.000Z');
  });

  it('выключенные правила остаются с текстом — их можно включить обратно без переписывания', () => {
    const rules = mergeAgentRules({ enabled: false, text: 'Свои правила', updatedAt: null });
    expect(rules.enabled).toBe(false);
    expect(rules.text).toBe('Свои правила');
  });

  it('пустой текст в настройке не затирает умолчание', () => {
    expect(mergeAgentRules({ enabled: true, text: '   ', updatedAt: null }).text).toBe(DEFAULT_AGENT_RULES);
  });

  it('мусор вместо значения настройки не роняет чтение', () => {
    expect(mergeAgentRules('строка вместо объекта').text).toBe(DEFAULT_AGENT_RULES);
    expect(mergeAgentRules({ enabled: 'да' }).enabled).toBe(true);
  });

  it('длина текста ограничена — правила уезжают в контекст каждого агента', () => {
    const rules = mergeAgentRules({ enabled: true, text: 'я'.repeat(MAX_RULES_LEN + 500), updatedAt: null });
    expect(rules.text.length).toBe(MAX_RULES_LEN);
  });
});

describe('чего не хватает в оформлении', () => {
  const full = {
    objectTypeKey: 'task',
    dueAt: '2026-10-23T00:00:00.000Z',
    assigneeIds: [158],
    data: { priority: 2, tags: ['Карточка-записи', 'стык'] },
    hasPage: true,
  };

  it('полностью оформленная задача не даёт замечаний', () => {
    expect(formattingTodo(full)).toEqual([]);
  });

  it('пустая задача перечисляет всё сразу', () => {
    const todo = formattingTodo({ objectTypeKey: 'task', data: {} });
    expect(todo).toHaveLength(5);
    expect(todo.join(' ')).toContain('set_page');
    expect(todo.join(' ')).toContain('priority');
    expect(todo.join(' ')).toContain('tags');
    expect(todo.join(' ')).toContain('dueAt');
    expect(todo.join(' ')).toContain('assigneeIds');
  });

  it('в «Разработке» (_dev) срок и исполнитель не требуются — их назначают на планировании', () => {
    const todo = formattingTodo({ objectTypeKey: 'task', data: { _dev: true } });
    expect(todo.join(' ')).not.toContain('dueAt');
    expect(todo.join(' ')).not.toContain('assigneeIds');
    expect(todo.join(' ')).toContain('set_page');
  });

  it('описание, приоритет, теги и место на доске требуются и в «Разработке»', () => {
    const todo = formattingTodo({ objectTypeKey: 'task', data: { _dev: true } });
    expect(todo).toHaveLength(4);
    expect(todo.join(' ')).toContain('place_on_board');
  });

  it('задачу вне «Разработки» на доску не гонят: там своя жизнь без колонок', () => {
    expect(formattingTodo(full).join(' ')).not.toContain('place_on_board');
  });

  it('пустой массив тегов не считается заполненным', () => {
    const todo = formattingTodo({ ...full, data: { priority: 2, tags: [] } });
    expect(todo.join(' ')).toContain('tags');
  });

  it('приоритет вне шкалы 1–3 считается незаполненным', () => {
    expect(formattingTodo({ ...full, data: { priority: 7, tags: ['баг'] } }).join(' ')).toContain('priority');
  });

  it('для не-задач срок и исполнитель не спрашиваются, описание — да', () => {
    const todo = formattingTodo({ objectTypeKey: 'contact', data: { priority: 1, tags: ['баг'] } });
    expect(todo.join(' ')).not.toContain('dueAt');
    expect(todo.join(' ')).toContain('set_page');
  });
});
