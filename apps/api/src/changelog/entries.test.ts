import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { CHANGES_DIR, loadChangeEntries, parseChangeEntry } from './entries.js';

const entry = (head: string, body = 'Письмо ждёт в «Исходящих» 30 секунд — его можно остановить.'): string =>
  `---\n${head}\n---\n${body}\n`;

describe('запись «Что нового»', () => {
  it('раздел, тип и текст для сотрудника', () => {
    expect(parseChangeEntry('mail-outbox-hold', entry('раздел: Почта\nтип: новое'))).toEqual({
      slug: 'mail-outbox-hold', section: 'Почта', kind: 'new',
      text: 'Письмо ждёт в «Исходящих» 30 секунд — его можно остановить.', roles: [], release: null,
    });
  });

  it('«исправлено» и ограничение по ролям', () => {
    const got = parseChangeEntry('fin-1c', entry('раздел: Финансы\nтип: исправлено\nкому: владелец, администратор'));
    expect(got.kind).toBe('fix');
    expect(got.roles).toEqual(['owner', 'admin']);
  });

  it('запись о прошлой версии — с версией и датой выхода', () => {
    const got = parseChangeEntry('docs-home', entry('раздел: Договоры и документы\nтип: новое\nверсия: 0.0.4\nдата: 2026-10-10'));
    expect(got.release).toEqual({ version: '0.0.4', date: '2026-10-10' });
    expect(parseChangeEntry('mail-x', entry('раздел: Почта\nтип: новое')).release).toBeNull();
  });

  it('прошлая версия — только до окна «Что нового» и только вместе с датой', () => {
    expect(() => parseChangeEntry('only-ver', entry('раздел: Почта\nтип: новое\nверсия: 0.0.4'))).toThrow(/вместе/);
    expect(() => parseChangeEntry('only-date', entry('раздел: Почта\nтип: новое\nдата: 2026-10-10'))).toThrow(/вместе/);
    expect(() => parseChangeEntry('late-ver', entry('раздел: Почта\nтип: новое\nверсия: 0.0.5\nдата: 2026-11-21')))
      .toThrow(/0\.0\.4 и раньше/);
    expect(() => parseChangeEntry('bad-date', entry('раздел: Почта\nтип: новое\nверсия: 0.0.4\nдата: 2026-13-40')))
      .toThrow(/дата/);
    expect(() => parseChangeEntry('bad-ver', entry('раздел: Почта\nтип: новое\nверсия: 4\nдата: 2026-10-10')))
      .toThrow(/версия/);
  });

  it('перенос строки в тексте — пробел, а не разрыв', () => {
    expect(parseChangeEntry('a-b-c', entry('раздел: Почта\nтип: новое', 'Первая строка\nвторая строка')).text)
      .toBe('Первая строка вторая строка');
  });

  it('ошибки называют файл и что не так', () => {
    expect(() => parseChangeEntry('no-head', 'текст без шапки')).toThrow(/no-head.*шапк/);
    expect(() => parseChangeEntry('bad-section', entry('раздел: Котики\nтип: новое'))).toThrow(/раздел «Котики»/);
    expect(() => parseChangeEntry('bad-kind', entry('раздел: Почта\nтип: улучшено'))).toThrow(/тип «улучшено»/);
    expect(() => parseChangeEntry('bad-role', entry('раздел: Почта\nтип: новое\nкому: все'))).toThrow(/кому «все»/);
    expect(() => parseChangeEntry('empty-text', entry('раздел: Почта\nтип: новое', '   '))).toThrow(/текст/);
    expect(() => parseChangeEntry('long-text', entry('раздел: Почта\nтип: новое', 'а'.repeat(601)))).toThrow(/600/);
    expect(() => parseChangeEntry('Письмо', entry('раздел: Почта\nтип: новое'))).toThrow(/имя файла/);
  });
});

// Тот же разбор, что на сервере при старте: битая запись в репозитории валит CI,
// а не молча пропадает из окна у сотрудников.
describe('записи в репозитории', () => {
  it('все разбираются без ошибок, имена не повторяются', async () => {
    const { entries, errors } = await loadChangeEntries(CHANGES_DIR);
    expect(errors).toEqual([]);
    expect(entries.length).toBeGreaterThan(0);
    expect(new Set(entries.map((e) => e.slug)).size).toBe(entries.length);
    expect(fileURLToPath(CHANGES_DIR)).toMatch(/changes\/?$/);
  });
});
