import { describe, expect, it } from 'vitest';
import { projectStatusOptions, projectsForStatus, projectsInScope, finishedProjectCount, performersEmptyText, projectsEmptyText, unsortedTitle } from './project-list';

const row = (open: number) => ({ tasks: { open } });

describe('статус проекта в аналитике', () => {
  const items = [{ ...row(1), status: 'Активен', statusKey: 'active' }, { ...row(0), status: 'Архив', statusKey: 'archived' }, { ...row(2), status: null }];
  it('показывает архив без дополнительного флага открытых задач', () => {
    expect(projectsForStatus(items, 'archived', false)).toEqual([items[1]]);
    expect(projectsForStatus(items, '', false)).toEqual([items[0], items[2]]);
    expect(projectsForStatus(items, '', true)).toEqual(items);
  });
  it('различает два статуса с одним названием', () => {
    const rows = ['review', 'old'].map(statusKey => ({ ...row(1), statusKey, status: 'Проверка' }));
    expect(projectStatusOptions(rows).map(s => s.label)).toEqual(['Проверка · review', 'Проверка · old']);
    expect(projectsForStatus(rows, 'review', false)).toEqual([rows[0]]);
  });
  it('не теряет проекты без статуса и поддерживает пользовательские статусы', () => {
    expect(projectsForStatus(items, null, true)).toEqual([items[2]]);
    expect(projectsForStatus(items, 'В ожидании', true)).toEqual([]);
  });
  it('projectsInScope ограничивает список выбранным продуктом (#665)', () => {
    const scoped = [{ projectId: 1, ...row(1) }, { projectId: 2, ...row(0) }];
    expect(projectsInScope(scoped, new Set([1]))).toEqual([scoped[0]]);
    expect(projectsInScope(scoped, null)).toEqual(scoped);
    expect(projectsInScope(scoped, undefined)).toEqual(scoped);
  });
});

describe('пустой список «Проекты» (GitLab #140)', () => {
  it('проектов не видно вовсе — так и говорим, и что переключатель не поможет', () => {
    const text = projectsEmptyText([], false, 0);
    expect(text).toContain('не виден ни один проект');
    expect(text).toContain('ничего не добавит');
    expect(projectsEmptyText([], true, 0)).toBe(text);
  });

  it('есть только завершённые — подсказываем включить и называем, сколько их', () => {
    expect(projectsEmptyText([row(0), row(0)], false, 0)).toContain('Завершённых — 2');
  });

  it('при нуле завершённых не советует включать «с завершёнными» (#665)', () => {
    expect(projectsEmptyText([row(2)], false, 0)).toBe('Проектов нет.');
  });

  it('список не пуст — текста нет', () => {
    expect(projectsEmptyText([row(3)], false, 1)).toBeNull();
  });

  it('счёт завершённых — проекты без открытых задач', () => {
    expect(finishedProjectCount([row(0), row(5), row(0)])).toBe(2);
    expect(finishedProjectCount([])).toBe(0);
  });
});

describe('«не разобрано» и пустой «Кто делает» (GitLab #168)', () => {
  it('подсказка говорит, что это и почему не в «Просрочено»', () => {
    const text = unsortedTitle({ overdue: 0, unsorted: 709 });
    expect(text).toContain('709');
    expect(text).toContain('Planfix или Weeek');
    expect(text).toContain('В «Просрочено» не входят');
  });

  it('все без исполнителя — перенесённые: так и говорим, и что делать', () => {
    const text = performersEmptyText({ overdue: 0, unsorted: 709, unassigned: 711, unassignedImported: 711 });
    expect(text).toBe('Исполнители не назначены: 711 открытых задач без исполнителя, все перенесены из Planfix или Weeek.'
      + ' Исполнители старых систем сотрудниками Team ERP не стали — назначьте их заново.');
  });

  it('часть перенесённых, часть своих — с числом', () => {
    expect(performersEmptyText({ overdue: 1, unsorted: 0, unassigned: 5, unassignedImported: 2 }))
      .toContain('5 открытых задач без исполнителя, 2 из них перенесены из Planfix или Weeek');
    expect(performersEmptyText({ overdue: 1, unsorted: 0, unassigned: 3, unassignedImported: 0 }))
      .toBe('Исполнители не назначены: 3 открытых задач без исполнителя, заведены здесь.');
  });

  it('без исполнителя ничего нет — не «считать некого», а почему пусто', () => {
    expect(performersEmptyText({ overdue: 0, unsorted: 0, unassigned: 0 })).toContain('открытых задач без исполнителя тоже нет');
  });
});
