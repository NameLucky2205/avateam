// Планирование через MCP: доски, размещение карточек и исполнители.
//
// До этих инструментов агент умел завести запись, но не мог положить её на
// доску и назначить исполнителя: размещение (`record_locations`) и
// `record_assignees` существовали только за сессией человека. Из-за этого
// задачи 60188–60205 висели вне доски, а разложить их мог лишь тот, у кого есть
// доступ к базе боевого сервера.
//
// Проверяется разбор недоверенных аргументов и то, что схемы инструментов
// закрыты для лишних полей: и то и другое идёт до обращения к базе, поэтому
// тест работает без неё (см. CLAUDE.md).
import { describe, it, expect } from 'vitest';

import { findTool, InvalidToolArgs, type McpTool } from '../mcp/tools.js';

const VIEWER = { userId: 174, role: 'admin' as const, isStaff: true };

function tool(name: string): McpTool {
  const found = findTool(name);
  if (!found) throw new Error(`Инструмент ${name} не зарегистрирован`);
  return found;
}

describe('инструменты планирования объявлены', () => {
  const names = ['create_board', 'list_boards', 'board_cards', 'place_on_board', 'remove_from_board', 'list_users', 'set_assignees'];

  it.each(names)('%s есть в списке инструментов', (name) => {
    expect(findTool(name)).not.toBeNull();
  });

  it.each(names)('%s не принимает лишних полей', (name) => {
    expect(tool(name).inputSchema.additionalProperties).toBe(false);
  });
});

describe('place_on_board: разбор аргументов', () => {
  it('требует запись и колонку', () => {
    expect(tool('place_on_board').inputSchema.required).toEqual(['recordId', 'columnId']);
  });

  it('без columnId — ошибка аргументов, а не поход в базу', async () => {
    await expect(tool('place_on_board').handler({ recordId: 60188 }, VIEWER))
      .rejects.toBeInstanceOf(InvalidToolArgs);
  });

  it('нечисловой recordId отвергается', async () => {
    await expect(tool('place_on_board').handler({ recordId: 'abc', columnId: 1 }, VIEWER))
      .rejects.toBeInstanceOf(InvalidToolArgs);
  });

  it('position принимает только top и bottom', async () => {
    await expect(tool('place_on_board').handler({ recordId: 1, columnId: 1, position: 'середина' }, VIEWER))
      .rejects.toBeInstanceOf(InvalidToolArgs);
  });

  it('описание называет колонку, а не доску: карточка кладётся в колонку', () => {
    expect(tool('place_on_board').description).toContain('list_boards');
  });

  // Жучок №158: закрытую задачу постановка не переоткрывает без согласия.
  it('reopen — только true/false: строка «true» отвергается до базы', async () => {
    await expect(tool('place_on_board').handler({ recordId: 1, columnId: 1, reopen: 'true' }, VIEWER))
      .rejects.toBeInstanceOf(InvalidToolArgs);
  });

  it('описание предупреждает: закрытую задачу без reopen не переоткрыть', () => {
    expect(tool('place_on_board').inputSchema.properties).toHaveProperty('reopen');
    expect(tool('place_on_board').description).toContain('reopen: true');
  });
});

describe('set_assignees: разбор аргументов', () => {
  it('требует запись и список исполнителей', () => {
    expect(tool('set_assignees').inputSchema.required).toEqual(['recordId', 'userIds']);
  });

  it('userIds не массив — ошибка аргументов', async () => {
    await expect(tool('set_assignees').handler({ recordId: 1, userIds: 174 }, VIEWER))
      .rejects.toBeInstanceOf(InvalidToolArgs);
  });

  it('строка вместо id внутри списка отвергается', async () => {
    await expect(tool('set_assignees').handler({ recordId: 1, userIds: ['кимми'] }, VIEWER))
      .rejects.toBeInstanceOf(InvalidToolArgs);
  });

  it('без userIds — ошибка: пустой список снимает всех, его надо передать явно', async () => {
    await expect(tool('set_assignees').handler({ recordId: 1 }, VIEWER))
      .rejects.toBeInstanceOf(InvalidToolArgs);
  });
});

describe('remove_from_board: разбор аргументов', () => {
  it('требует доску и запись', () => {
    expect(tool('remove_from_board').inputSchema.required).toEqual(['boardId', 'recordId']);
  });

  it('без boardId — ошибка аргументов', async () => {
    await expect(tool('remove_from_board').handler({ recordId: 1 }, VIEWER))
      .rejects.toBeInstanceOf(InvalidToolArgs);
  });
});

describe('board_cards: разбор аргументов', () => {
  it('требует доску', () => {
    expect(tool('board_cards').inputSchema.required).toEqual(['boardId']);
  });

  it('без boardId — ошибка аргументов', async () => {
    await expect(tool('board_cards').handler({}, VIEWER)).rejects.toBeInstanceOf(InvalidToolArgs);
  });
});

describe('update_record: срок и связи правятся агентом', () => {
  const props = () => tool('update_record').inputSchema.properties.patch as {
    properties: Record<string, unknown>; additionalProperties?: boolean;
  };

  it.each(['dueAt', 'startAt', 'projectId', 'parentId'])('patch принимает %s', (field) => {
    expect(props().properties).toHaveProperty(field);
  });

  it('patch по-прежнему закрыт для неизвестных полей', () => {
    expect(props().additionalProperties).toBe(false);
  });

  it('исполнителей меняет set_assignees, а не patch: в схеме их нет', () => {
    expect(props().properties).not.toHaveProperty('assigneeIds');
    expect(tool('update_record').description).toContain('set_assignees');
  });
});

describe('create_board: разбор аргументов до обращения к базе', () => {
  it('требует только название', () => {
    expect(tool('create_board').inputSchema.required).toEqual(['name']);
  });

  it('пустое название — ошибка аргументов', async () => {
    await expect(tool('create_board').handler({ name: '  ' }, VIEWER)).rejects.toBeInstanceOf(InvalidToolArgs);
  });

  it('дата не в формате ГГГГ-ММ-ДД отвергается', async () => {
    await expect(tool('create_board').handler({ name: 'октябрь 2026', startsOn: '01.10.2026' }, VIEWER))
      .rejects.toBeInstanceOf(InvalidToolArgs);
  });

  it('окончание раньше начала отвергается', async () => {
    await expect(tool('create_board').handler({ name: 'октябрь 2026', startsOn: '2026-10-31', endsOn: '2026-10-01' }, VIEWER))
      .rejects.toBeInstanceOf(InvalidToolArgs);
  });

  it('слишком длинное название отвергается', async () => {
    await expect(tool('create_board').handler({ name: 'я'.repeat(201) }, VIEWER)).rejects.toBeInstanceOf(InvalidToolArgs);
  });
});

describe('инструменты багрепортов объявлены и проверяют аргументы до базы', () => {
  const names = ['list_bug_reports', 'bug_report_comments', 'comment_bug_report', 'resolve_bug_report'];
  it.each(names)('%s есть и закрыт для лишних полей', (name) => {
    expect(tool(name).inputSchema.additionalProperties).toBe(false);
  });
  it('ответ без текста — ошибка аргументов', async () => {
    await expect(tool('comment_bug_report').handler({ reportId: 81, text: ' ' }, VIEWER)).rejects.toBeInstanceOf(InvalidToolArgs);
  });
  it('закрытие без номера — ошибка аргументов', async () => {
    await expect(tool('resolve_bug_report').handler({}, VIEWER)).rejects.toBeInstanceOf(InvalidToolArgs);
  });
  it('переписка без номера репорта — ошибка аргументов', async () => {
    await expect(tool('bug_report_comments').handler({}, VIEWER)).rejects.toBeInstanceOf(InvalidToolArgs);
  });
  it('неизвестный статус списка — ошибка аргументов', async () => {
    await expect(tool('list_bug_reports').handler({ status: 'всё' }, VIEWER)).rejects.toBeInstanceOf(InvalidToolArgs);
  });
});
