import { describe, expect, it } from 'vitest';
import { toolGuide } from './tool-guide.js';

describe('памятка по инструментам в initialize', () => {
  it('раздел о почте — только ключу с почтой; без почты и создания записей памятка пуста', () => {
    expect(toolGuide(['mail_list_messages'])).toContain('ПОЧТА');
    expect(toolGuide(['mail_list_messages'])).toContain('dry_run');
    expect(toolGuide(['get_record'])).toBe('');
    // Старый ключ без списка почту не получает — и памятки о ней тоже.
    expect(toolGuide(null)).not.toContain('ПОЧТА');
  });

  it('раздел о заведении багов и шкале P0–P3 уходит ключу с create_record и старому ключу без списка', () => {
    const forCreator = toolGuide(['create_record']);
    expect(forCreator).toContain('P0');
    expect(forCreator).toContain('P3');
    expect(forCreator).toContain('search_records');
    expect(forCreator).toContain('шаги воспроизведения');
    expect(forCreator).toContain('ожидаемый результат');
    expect(forCreator).toContain('критерий готовности');
    expect(forCreator).not.toContain('ПОЧТА');

    const forLegacy = toolGuide(null);
    expect(forLegacy).toContain('P0');
    expect(forLegacy).toContain('idempotencyKey');
    expect(forLegacy).not.toContain('ПОЧТА');
  });

  it('раздел про спринты, путь кода и безопасные повторы уходит только ключам с соответствующими инструментами', () => {
    const forSprint = toolGuide(['close_sprint']);
    expect(forSprint).toContain('dry_run');
    expect(forSprint).toContain('idempotencyKey');
    expect(forSprint).toContain('get_task_code_path');
    expect(forSprint).not.toContain('ПОЧТА');
  });
});
