import { describe, it, expect } from 'vitest';
import { matchCommands, SLASH_COMMANDS } from './slash-commands';

/**
 * Отбор команд «/». Человек набирает по-разному — «чек», «todo», «галочки» — и
 * должен попадать в одну и ту же команду, иначе меню выглядит сломанным.
 */
describe('поиск команд', () => {
  it('пустой запрос показывает все команды', () => {
    expect(matchCommands('')).toHaveLength(SLASH_COMMANDS.length);
  });

  it('находит по началу названия', () => {
    expect(matchCommands('загол').map((c) => c.action)).toContain('heading');
  });

  it('находит по русскому и английскому синониму', () => {
    expect(matchCommands('чек').map((c) => c.action)).toContain('taskList');
    expect(matchCommands('todo').map((c) => c.action)).toContain('taskList');
    expect(matchCommands('галочк').map((c) => c.action)).toContain('taskList');
  });

  it('регистр не важен', () => {
    expect(matchCommands('КОД').map((c) => c.action)).toContain('codeBlock');
  });

  it('блоки документа находятся по русским и английским словам', () => {
    expect(matchCommands('таблиц').map((c) => c.action)).toContain('table');
    expect(matchCommands('вынос').map((c) => c.action)).toContain('callout');
    expect(matchCommands('сверн').map((c) => c.action)).toContain('details');
    expect(matchCommands('спойлер').map((c) => c.action)).toContain('details');
  });

  it('на бессмыслицу возвращает пусто, а не весь список', () => {
    expect(matchCommands('ъъъ')).toEqual([]);
  });

  it('у каждой команды есть название и пояснение', () => {
    for (const c of SLASH_COMMANDS) {
      expect(c.title.length).toBeGreaterThan(2);
      expect(c.hint.length).toBeGreaterThan(2);
    }
  });
});
