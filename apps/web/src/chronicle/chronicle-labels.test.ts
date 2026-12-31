import { describe, expect, it } from 'vitest';
import {
  chronicleDetailsLabel,
  chronicleRecordLabel,
  chronicleTypeLabel,
} from './chronicle-labels';

describe('локализация подписей «Хроники»', () => {
  it('переводит системные события SLA и доски на русский язык', () => {
    expect(chronicleDetailsLabel({ type: 'system', details: 'sla_escalation' })).toBe('Эскалация SLA');
    expect(chronicleDetailsLabel({ type: 'system', details: 'sla_breached' })).toBe('Просрочка SLA');
    expect(chronicleDetailsLabel({ type: 'system', details: 'sla_warning' })).toBe('Предупреждение SLA');
    expect(chronicleDetailsLabel({ type: 'system', details: 'column_move' })).toBe('перенос на доске');
    expect(chronicleDetailsLabel({ type: 'system', details: 'escalate_dev' })).toBe('эскалация в разработку');
    expect(chronicleDetailsLabel({ type: 'system', details: 'support_line' })).toBe('линия поддержки');
  });

  it('переводит списки изменённых полей разработки и базовых полей записи', () => {
    expect(
      chronicleDetailsLabel({
        type: 'field_change',
        details: 'severity, component, environment, priority',
      }),
    ).toBe('Серьёзность, Компонент, Окружение, Приоритет');

    expect(
      chronicleDetailsLabel({
        type: 'field_change',
        details: 'slaDeadlineAt, storyPoints, estimate, dueAt',
      }),
    ).toBe('Срок SLA, Оценка (SP), Оценка, Срок');
  });

  it('переводит типы действий и названия безымянных записей', () => {
    expect(chronicleTypeLabel('field_change')).toBe('изменил поле');
    expect(chronicleTypeLabel('sla_escalation')).toBe('эскалация SLA');
    expect(chronicleTypeLabel('sla_breached')).toBe('просрочка SLA');
    expect(chronicleRecordLabel({ recordTitle: '', objectTypeKey: 'ticket', recordId: 42 }))
      .toBe('Обращение без названия · #42');
    expect(chronicleRecordLabel({ recordTitle: 'Сбой ЛИС', objectTypeKey: 'ticket', recordId: 42 }))
      .toBe('Сбой ЛИС');
  });
});
