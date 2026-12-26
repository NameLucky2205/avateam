import { describe, expect, it } from 'vitest';
import {
  DEV_NOTIFICATION_TYPES,
  formatReturnReason,
  isTaskReturnReason,
  returnReasonRequiresNote,
  statusChangeSchema,
  TASK_RETURN_REASONS,
  taskReturnReasonLabel,
} from './index.js';

describe('task-return-reason (#404)', () => {
  it('содержит все 5 канонических причин возврата и требует пояснение только для other', () => {
    expect(TASK_RETURN_REASONS.map((r) => r.key)).toEqual([
      'not_working', 'wrong_result', 'off_mockup', 'no_tests', 'other',
    ]);
    expect(isTaskReturnReason('not_working')).toBe(true);
    expect(isTaskReturnReason('unknown')).toBe(false);
    expect(taskReturnReasonLabel('off_mockup')).toBe('Не по макету');
    expect(returnReasonRequiresNote('other')).toBe(true);
    expect(returnReasonRequiresNote('no_tests')).toBe(false);
  });

  it('форматирует причину возврата с пояснением и без него', () => {
    expect(formatReturnReason('not_working')).toBe('Не работает');
    expect(formatReturnReason('other', '  Упал импорт  ')).toBe('Другое: Упал импорт');
  });

  it('statusChangeSchema принимает returnReason и returnNote', () => {
    expect(statusChangeSchema.parse({
      statusKey: 'in_progress',
      returnReason: 'no_tests',
      returnNote: 'Нет unit-тестов',
    })).toMatchObject({ statusKey: 'in_progress', returnReason: 'no_tests', returnNote: 'Нет unit-тестов' });
  });
});

describe('dev-notifications (#431)', () => {
  it('объявляет все 5 типов адресных уведомлений раздела Разработка', () => {
    expect(DEV_NOTIFICATION_TYPES.map((t) => t.type)).toEqual([
      'task_returned', 'blocker_resolved', 'decision_needed', 'pipeline_failed', 'release_at_risk',
    ]);
  });
});
