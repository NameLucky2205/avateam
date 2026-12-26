// Жучок №113 (и предложение №182): поставить наблюдателя задачи было негде.
// Роль «наблюдатель» (record_assignees.role = 'auditor') в модели есть — он
// видит запись, получает уведомления и ничего в ней не меняет. Здесь — правила
// назначения и слова, которыми о нём говорят лента и уведомление.
import { describe, expect, it } from 'vitest';
import { assigneeChangeText, assignedNotice, planRoleAssignment } from '../record-roles.js';

describe('слова ленты и уведомления по роли', () => {
  it('исполнитель — как раньше', () => {
    expect(assigneeChangeText('assignee', 'added', 'Пётр')).toBe('назначен исполнитель: Пётр');
    expect(assigneeChangeText('assignee', 'removed', 'Пётр')).toBe('снят исполнитель: Пётр');
    expect(assignedNotice('assignee', 'Отчёт')).toBe('Вас назначили исполнителем: «Отчёт»');
  });

  it('наблюдатель не называется исполнителем', () => {
    expect(assigneeChangeText('auditor', 'added', 'Антон')).toBe('добавлен наблюдатель: Антон');
    expect(assigneeChangeText('auditor', 'removed', 'Антон')).toBe('снят наблюдатель: Антон');
    expect(assignedNotice('auditor', 'Отчёт')).toBe('Вас добавили наблюдателем: «Отчёт»');
  });

  it('участник — своим словом', () => {
    expect(assigneeChangeText('participant', 'added', 'Ия')).toBe('добавлен участник: Ия');
    expect(assignedNotice('participant', 'Отчёт')).toBe('Вас добавили участником: «Отчёт»');
  });
});

describe('назначение наблюдателем', () => {
  it('себя наблюдателем не поставить: снять отметку было бы уже нельзя', () => {
    const plan = planRoleAssignment({ role: 'auditor', userId: 7, actorId: 7, currentRoles: [] });
    expect(plan).toEqual({ ok: false, status: 400, error: expect.stringContaining('Себя наблюдателем') });
  });

  it('исполнителя наблюдателем не сделать — он потерял бы право менять задачу', () => {
    const plan = planRoleAssignment({ role: 'auditor', userId: 5, actorId: 1, currentRoles: ['assignee'] });
    expect(plan).toEqual({ ok: false, status: 409, error: expect.stringContaining('уже исполнитель') });
  });

  it('другого сотрудника — можно', () => {
    expect(planRoleAssignment({ role: 'auditor', userId: 5, actorId: 1, currentRoles: [] }))
      .toEqual({ ok: true, dropAuditor: false });
  });

  it('наблюдателя назначили исполнителем — отметка наблюдателя снимается, иначе он не смог бы работать', () => {
    expect(planRoleAssignment({ role: 'assignee', userId: 5, actorId: 1, currentRoles: ['auditor'] }))
      .toEqual({ ok: true, dropAuditor: true });
    expect(planRoleAssignment({ role: 'assignee', userId: 5, actorId: 5, currentRoles: [] }))
      .toEqual({ ok: true, dropAuditor: false });
  });
});
