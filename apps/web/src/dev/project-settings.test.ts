// Правила экрана «Настройки проекта» и колонок доски (GitLab #397).
import { describe, expect, it } from 'vitest';
import { parseWipLimit, shiftColumn } from './board-columns';
import { mainMembership, membersWithoutAccess, parseSettingsSection, settingsSections } from './project-settings';

describe('разделы', () => {
  it('есть только те, за которыми стоит настройка; у проекта без кода нет выкладки', () => {
    expect(settingsSections('gitlab').map((s) => s.label)).toEqual([
      'Основное', 'Команда и роли', 'Доска и колонки', 'Автоматизация', 'Разбор',
      'Код и репозиторий', 'Окружения и выкладка', 'История изменений', 'Архив проекта',
    ]);
    expect(settingsSections('none').map((s) => s.key)).not.toContain('deploy');
    expect(settingsSections(null).map((s) => s.key)).toContain('deploy');
  });

  it('незнакомый раздел в адресе — «Основное»', () => {
    expect(parseSettingsSection('team')).toBe('team');
    expect(parseSettingsSection('ready')).toBe('about');
    expect(parseSettingsSection(null)).toBe('about');
  });
});

describe('команда', () => {
  const team = [{ userId: 1, isAgent: false }, { userId: 2, isAgent: false }, { userId: 3, isAgent: true }];
  it('кто не увидит закрытый проект: владелец и выбранные видят, агенты не в счёт', () => {
    const v = (mode: 'all' | 'private' | 'selected', userIds: number[] = []) => ({ mode, userIds, ownerId: 1, canManage: true });
    expect([...membersWithoutAccess(team, v('all'))]).toEqual([]);
    expect([...membersWithoutAccess(team, v('private'))]).toEqual([2]);
    expect([...membersWithoutAccess(team, v('selected', [2]))]).toEqual([]);
    expect([...membersWithoutAccess(team, null)]).toEqual([]);
  });

  it('из нескольких отметок показываем старшую', () => {
    expect(mainMembership(['participant', 'assignee'])).toBe('assignee');
    expect(mainMembership(['auditor'])).toBe('auditor');
  });
});

describe('колонки', () => {
  it('предел: пусто — нет предела, негодное — отказ', () => {
    expect(parseWipLimit(' ')).toBeNull();
    expect(parseWipLimit('3')).toBe(3);
    for (const bad of ['0', '-1', '1.5', 'три']) expect(parseWipLimit(bad)).toBeUndefined();
  });

  it('сдвиг на шаг; с края двигать некуда', () => {
    expect(shiftColumn([1, 2, 3], 2, 1)).toEqual([1, 3, 2]);
    expect(shiftColumn([1, 2, 3], 1, -1)).toBeNull();
    expect(shiftColumn([1, 2, 3], 9, 1)).toBeNull();
  });
});
