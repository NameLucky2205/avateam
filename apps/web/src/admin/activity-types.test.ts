import { describe, expect, it } from 'vitest';
import { ACTIVITY_LABELS, PRESENCE_HINT, presenceText, type UserPresence } from './activity-types';

const base: UserPresence = { userId: 1, online: false, lastActiveAt: null, lastLoginAt: null, lastApiAt: null };

describe('presenceText: статус «В сети» (окно 5 минут для всех)', () => {
  it('вкладка ERP — «В сети»', () => {
    expect(presenceText({ ...base, online: true, via: 'browser' })).toBe('В сети');
  });
  it('агент по MCP без вкладки — «В сети · по API»', () => {
    expect(presenceText({ ...base, online: true, via: 'api' })).toBe('В сети · по API');
  });
  it('нет сигнала — «Не в сети»; нет данных — подпись по месту', () => {
    expect(presenceText({ ...base, via: null })).toBe('Не в сети');
    expect(presenceText(undefined)).toBe('Нет данных о присутствии');
    expect(presenceText(null, 'Присутствие неизвестно')).toBe('Присутствие неизвестно');
  });
  it('подсказка называет окно 5 минут и API', () => {
    expect(PRESENCE_HINT).toContain('5 минут');
    expect(PRESENCE_HINT).toContain('API');
  });
});

describe('ACTIVITY_LABELS (#752)', () => {
  it('содержит подписи для action.added, record.assignee_changed и сохраняет исторический record.comment_added', () => {
    expect(ACTIVITY_LABELS['action.added']).toBe('Действие в ленте');
    expect(ACTIVITY_LABELS['record.assignee_changed']).toBe('Сменён исполнитель');
    expect(ACTIVITY_LABELS['record.comment_added']).toBe('Добавлен комментарий');
  });
});
