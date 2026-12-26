// GitLab #337: первый исполнитель отвечает за задачу.
import { describe, expect, it } from 'vitest';
import { responsibleId, responsibleIndex } from './task-responsible';

describe('кто отвечает за задачу', () => {
  it('первый исполнитель в порядке сервера, а не первый по id', () => {
    expect(responsibleId([{ id: 9, role: 'assignee' }, { id: 3, role: 'assignee' }])).toBe(9);
  });
  it('наблюдатель и участник, назначенные раньше, отвечающими не становятся', () => {
    expect(responsibleId([{ id: 5, role: 'auditor' }, { id: 6, role: 'participant' }, { id: 7, role: 'assignee' }])).toBe(7);
  });
  it('строка без роли считается исполнителем', () => {
    expect(responsibleId([{ id: 4 }, { id: 2, role: 'assignee' }])).toBe(4);
    expect(responsibleId([{ id: 4, role: null }])).toBe(4);
  });
  it('человек в двух ролях отмечается один раз — строкой исполнителя, а не наблюдателя', () => {
    // Сверка по id пометила бы обе его строки в карточке.
    expect(responsibleIndex([{ id: 5, role: 'auditor' }, { id: 5, role: 'assignee' }, { id: 6, role: 'assignee' }])).toBe(1);
  });
  it('без исполнителей отвечающего нет', () => {
    expect(responsibleIndex([])).toBe(-1);
    expect(responsibleId([])).toBeNull();
    expect(responsibleId([{ id: 5, role: 'auditor' }])).toBeNull();
  });
});
