import { describe, expect, it } from 'vitest';
import { projectDeleteProblem } from './project-delete.js';

describe('удаление проекта: только пустой (GitLab #372)', () => {
  it('пустой проект удалять можно', () => {
    expect(projectDeleteProblem({ tasks: 0, children: 0 })).toBeNull();
  });

  it('проект с задачами не удаляется — отказ ведёт в архив и называет число', () => {
    const problem = projectDeleteProblem({ tasks: 3, children: 0 });
    expect(problem).toContain('3');
    expect(problem).toContain('архив');
  });

  it('проект с вложенными не удаляется, пока их не вынесли', () => {
    expect(projectDeleteProblem({ tasks: 0, children: 2 })).toContain('вложены');
  });

  it('задачи важнее вложенности: первым называем то, что удалить нельзя совсем', () => {
    expect(projectDeleteProblem({ tasks: 1, children: 1 })).toContain('задачи');
  });
});
