import { describe, expect, it } from 'vitest';
import { dependentsLines, dependentsScope } from './dependents-text';
import type { RecordDependents } from '../api';

// GitLab #103: «На удаление» контрагента называет его сделки и контакты.
const deps: RecordDependents = {
  total: 6,
  groups: [
    { relation: 'counterparty', typeKey: 'deal', typeName: 'Сделка', count: 1, samples: [{ id: 60809, title: 'QA сделка' }] },
    { relation: 'counterparty', typeKey: 'contact', typeName: 'Контакт', count: 1, samples: [{ id: 60808, title: 'Иван' }] },
    { relation: 'link', typeKey: 'task', typeName: 'Задача', count: 4, samples: [{ id: 3, title: '' }, { id: 2, title: 'б' }, { id: 1, title: 'а' }] },
  ],
};

describe('«Затронет» в подтверждении удаления', () => {
  it('называет связанные по номеру и имени, по видам связи', () => {
    expect(dependentsLines(deps)).toEqual([
      'указана контрагентом: Сделка — 1: #60809 «QA сделка»; Контакт — 1: #60808 «Иван»',
      'связи: Задача — 4: #3 «без названия», #2 «б», #1 «а» и ещё 1',
    ]);
    const scope = dependentsScope(deps, false);
    expect(scope).toContain('Эта запись и ссылки на неё (6)');
    expect(scope).toContain('#60809 «QA сделка»');
    expect(scope).toContain('пропадёт ссылка');
  });

  it('без связей — только эта запись', () => {
    expect(dependentsScope({ total: 0, groups: [] }, false)).toBe('Только эта запись — другие на неё не ссылаются.');
  });

  it('не удалось узнать — не притворяется, что связей нет', () => {
    expect(dependentsScope(null, true)).toMatch(/проверить не удалось/);
  });
});
