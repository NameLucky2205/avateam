import { describe, it, expect } from 'vitest';
import { chatToolDefs, describeAction, isWriteTool } from '../src/ai/chat-tools.js';

/**
 * Что ассистенту позволено сделать самому, а что — только предложить.
 *
 * Читающий инструмент безобиден: ошибся в запросе — нашёл не то, и только.
 * Пишущий меняет общие данные, и ошибка модели становится чужой задачей,
 * чужим статусом, лишним комментарием в ленте клиента. Поэтому поиск и чтение
 * идут сразу, а создание и правка возвращаются человеку карточкой действия:
 * он видит, что именно собираются сделать, и нажимает «Сделать» (решение
 * владельца, 14.09.2026).
 */

describe('набор инструментов ассистента', () => {
  it('содержит поиск и чтение записей', () => {
    const names = chatToolDefs().map((t) => t.name);

    expect(names).toContain('search_records');
    expect(names).toContain('get_record');
  });

  it('«мои задачи по сроку» — отдельный читающий инструмент (жучок №157)', () => {
    // На «Какие мои задачи просрочены?» модель искала слово «просроченные»
    // полнотекстом и находила договор с этим словом в названии.
    const myTasks = chatToolDefs().find((t) => t.name === 'my_tasks');
    expect(myTasks?.description).toContain('просроченные');
    expect(isWriteTool('my_tasks')).toBe(false);
  });

  it('содержит создание задач и работу с лентой', () => {
    const names = chatToolDefs().map((t) => t.name);

    expect(names).toContain('create_record');
    expect(names).toContain('add_comment');
    expect(names).toContain('set_status');
  });

  /*
   * Служебные инструменты агентов (учёт своих минут и токенов, отметки о
   * коммитах) человеку в чате не нужны, а каждая лишняя схема — это токены в
   * каждом запросе и лишний повод модели запутаться.
   */
  it('не тащит в чат служебное хозяйство агентов', () => {
    const names = chatToolDefs().map((t) => t.name);

    expect(names).not.toContain('log_tokens');
    expect(names).not.toContain('link_commit');
    expect(names).not.toContain('take_in_work');
  });

  it('каждый инструмент описан схемой аргументов', () => {
    for (const tool of chatToolDefs()) {
      expect(tool.description.length).toBeGreaterThan(0);
      expect(tool.parameters).toHaveProperty('type', 'object');
    }
  });
});

describe('чтение и запись разделены', () => {
  it('поиск и чтение — не запись', () => {
    expect(isWriteTool('search_records')).toBe(false);
    expect(isWriteTool('get_record')).toBe(false);
    expect(isWriteTool('list_boards')).toBe(false);
  });

  it('создание, правка и статусы — запись', () => {
    expect(isWriteTool('create_record')).toBe(true);
    expect(isWriteTool('update_record')).toBe(true);
    expect(isWriteTool('add_comment')).toBe(true);
    expect(isWriteTool('set_status')).toBe(true);
    expect(isWriteTool('set_assignees')).toBe(true);
  });

  /*
   * Незнакомое имя считаем записью намеренно: если инструмент появится, а
   * список не обновят, он попадёт под подтверждение, а не мимо него.
   */
  it('незнакомый инструмент считает записью', () => {
    expect(isWriteTool('drop_everything')).toBe(true);
  });
});

describe('описание действия для человека', () => {
  it('создание задачи называет тип и заголовок', () => {
    const text = describeAction('create_record', { objectTypeKey: 'task', title: 'Починить панель' });

    expect(text).toContain('Починить панель');
    expect(text).toMatch(/созда/i);
  });

  it('комментарий показывает запись и текст', () => {
    const text = describeAction('add_comment', { recordId: 60225, text: 'Взял в работу' });

    expect(text).toContain('60225');
    expect(text).toContain('Взял в работу');
  });

  it('смена статуса называет запись и целевой статус', () => {
    const text = describeAction('set_status', { recordId: 60225, statusKey: 'done' });

    expect(text).toContain('60225');
    expect(text).toContain('done');
  });

  /*
   * Длинный текст в заголовке кнопки превращается в простыню: смысл действия
   * виден в первых словах, остальное человек прочитает в самой записи.
   */
  it('длинный текст подрезает', () => {
    const text = describeAction('add_comment', { recordId: 1, text: 'а'.repeat(300) });

    expect(text.length).toBeLessThan(200);
  });

  it('незнакомому инструменту даёт честное общее описание', () => {
    expect(describeAction('unknown_tool', {})).toContain('unknown_tool');
  });
});
