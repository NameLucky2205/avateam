import { describe, it, expect } from 'vitest';
import { matchUsers, toRecordCandidates, moveIndex, mentionHtml } from './mention-suggest';
import type { MentionUser } from './record-detail';

/**
 * Подсказки упоминаний. Разметку проверяем отдельно: её разбирает сервер, и
 * расхождение формата означает молча потерянные связи и уведомления.
 */
const users: MentionUser[] = [
  { id: 1, login: 'petrov', name: 'Пётр Петров' },
  { id: 2, login: 'ivanov', name: 'Иван Иванов' },
  { id: 3, login: 'a.sidorov', name: 'Анна Сидорова' },
];

describe('люди', () => {
  it('ищутся и по логину, и по имени', () => {
    expect(matchUsers(users, 'petr').map((c) => c.id)).toEqual([1]);
    expect(matchUsers(users, 'Анна').map((c) => c.id)).toEqual([3]);
  });

  it('пустой запрос показывает всех', () => {
    expect(matchUsers(users, '')).toHaveLength(3);
  });

  it('в подсказке виден логин, а рядом — имя', () => {
    const [c] = matchUsers(users, 'ivanov');
    expect(c?.label).toBe('@ivanov');
    expect(c?.hint).toBe('Иван Иванов');
  });

  it('регистр не важен', () => {
    expect(matchUsers(users, 'PETROV')).toHaveLength(1);
  });
});

describe('записи', () => {
  it('в подсказке номер и название, справа — тип', () => {
    const [c] = toRecordCandidates([{ id: 1215, title: 'Договор с Контуром', objectTypeName: 'Договор' }]);
    expect(c?.label).toBe('#1215 Договор с Контуром');
    expect(c?.hint).toBe('Договор');
    expect(c?.kind).toBe('record');
  });

  it('список ограничен, чтобы не закрыть собой пол-экрана', () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ id: i + 1, title: `Запись ${i}`, objectTypeName: 'Задача' }));
    expect(toRecordCandidates(many)).toHaveLength(8);
  });
});

describe('движение по списку', () => {
  it('закольцовано в обе стороны', () => {
    expect(moveIndex(2, 1, 3)).toBe(0);
    expect(moveIndex(0, -1, 3)).toBe(2);
  });

  it('пустой список не ломает выбор', () => {
    expect(moveIndex(0, 1, 0)).toBe(0);
  });
});

describe('разметка упоминания', () => {
  it('совпадает с тем, что разбирает сервер', () => {
    const html = mentionHtml({ kind: 'record', id: 1215, label: '#1215 Договор', hint: 'Договор' });
    expect(html).toBe('<span data-mention="record" data-id="1215">#1215 Договор</span>');
  });

  it('угловые скобки в названии не создают новых тегов', () => {
    const html = mentionHtml({ kind: 'record', id: 7, label: '#7 <b>Взлом</b>', hint: 'Задача' });
    expect(html).not.toContain('<b>');
    expect(html).toContain('data-id="7"');
  });
});
