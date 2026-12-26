import { describe, expect, it } from 'vitest';
import { accessCandidates, accessSummary, toAccessInput, type AccessRow } from './wiki-access-form';

const people = [
  { id: 1, login: 'anna', name: 'Анна Петрова', kind: 'staff', status: 'active', type: 'user' },
  { id: 2, login: 'bot', name: 'Агент', kind: 'agent', status: 'active', type: 'user' },
  { id: 3, login: 'boris', name: 'Борис', kind: 'staff', status: 'blocked', type: 'user' },
  { id: 4, login: 'client', name: 'Клиент', kind: 'client', status: 'active', type: 'user' },
  { id: 5, login: 'vera', name: 'Вера', kind: 'staff', status: 'active', type: 'user' },
];
const teams = [{ id: 10, name: 'Разработка', isDefault: false, memberCount: 4 }];
const rows: AccessRow[] = [{ kind: 'user', id: 1, name: 'Анна Петрова', level: 'view' }];

describe('форма доступа к странице вики (GitLab #194)', () => {
  it('предлагает команды и действующих сотрудников, которых ещё нет в списке и которые не автор', () => {
    const got = accessCandidates(people as never, teams, rows, '', 5);
    expect(got.map((c) => `${c.kind}:${c.id}`)).toEqual(['team:10']);
    expect(accessCandidates(people as never, teams, rows, '', null).map((c) => `${c.kind}:${c.id}`)).toEqual(['team:10', 'user:5']);
  });

  it('ищет по имени, логину и названию команды', () => {
    expect(accessCandidates(people as never, teams, [], 'ан', null).map((c) => c.name)).toEqual(['Анна Петрова']);
    expect(accessCandidates(people as never, teams, [], 'VERA', null).map((c) => c.id)).toEqual([5]);
    expect(accessCandidates(people as never, teams, [], 'разраб', null).map((c) => c.kind)).toEqual(['team']);
  });

  it('тело запроса: сотрудник — userId, команда — teamId', () => {
    expect(toAccessInput('restricted', [...rows, { kind: 'team', id: 10, name: 'Разработка', level: 'edit' }])).toEqual({
      mode: 'restricted', grants: [{ userId: 1, level: 'view' }, { teamId: 10, level: 'edit' }],
    });
  });

  it('пояснение называет, кто увидит страницу', () => {
    expect(accessSummary('all', [])).toBe('Читают все сотрудники. Правят автор и администраторы.');
    expect(accessSummary('all', [{ kind: 'user', id: 1, name: 'Анна', level: 'edit' }]))
      .toBe('Читают все сотрудники. Правят автор, администраторы и те, кому выдана правка.');
    expect(accessSummary('restricted', [])).toBe('Видят только автор и администраторы.');
    expect(accessSummary('restricted', rows)).toBe('Видят автор, администраторы и перечисленные ниже. Остальным страницы и всего, что в ней, нет.');
  });
});
