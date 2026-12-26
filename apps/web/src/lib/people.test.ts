import { describe, it, expect } from 'vitest';

import { assigneeFilterGroups, personLabel, pickerGroups, type Person } from './people';

/**
 * Кто попадает в выбор исполнителя и в каком порядке.
 *
 * Список был плоским и отсортированным по id: шесть агентов сидели в самом
 * низу за восемнадцатью людьми и ничем не отличались от них. Задачи при этом
 * решают агенты — значит они и должны быть первыми, отдельной группой.
 *
 * Заблокированные и отключённые учётки из выбора уходят: назначить на них
 * задачу нельзя, а в списке они отнимают внимание.
 */
const person = (over: Partial<Person> & { id: number }): Person => ({
  login: `user${over.id}`,
  name: `Человек ${over.id}`,
  role: 'member',
  kind: 'staff',
  status: 'active',
  type: 'user',
  ...over,
});

describe('pickerGroups', () => {
  it('скрывает только отмеченную сервером учётку, не угадывая по логину или виду', () => {
    const support = person({ id: 1, kind: 'agent', name: 'Служебная запись', login: 'agent', canBeAssignee: false });
    const users = [
      support, person({ id: 2, kind: 'agent', login: 'gitlab-bot', canBeAssignee: true }),
      person({ id: 3, login: 'agent' }), person({ id: 4, kind: 'agent', login: 'agent-build' }),
    ];
    expect(pickerGroups(users).flatMap((g) => g.people.map((p) => p.id)).sort()).toEqual([2, 3, 4]);
    expect(pickerGroups(users, { query: 'служебная' })).toEqual([]);
    expect(personLabel(support)).toBe('Служебная запись');
    expect(pickerGroups([support], { selected: [1] })[0]?.people).toEqual([support]);
    expect(assigneeFilterGroups([support])[0]?.people).toEqual([support]);
  });

  it('агенты идут отдельной группой и первыми', () => {
    const groups = pickerGroups([
      person({ id: 1, name: 'Андрей Соколов' }),
      person({ id: 158, name: 'Клод Разработчик', kind: 'agent' }),
    ]);

    expect(groups.map((g) => g.key)).toEqual(['agent', 'staff']);
    expect(groups[0]?.people.map((p) => p.id)).toEqual([158]);
    expect(groups[1]?.people.map((p) => p.id)).toEqual([1]);
  });

  it('выбрасывает заблокированных и отключённых', () => {
    const groups = pickerGroups([
      person({ id: 1 }),
      person({ id: 150, status: 'blocked' }),
      person({ id: 134, status: 'disabled' }),
    ]);

    expect(groups.flatMap((g) => g.people.map((p) => p.id))).toEqual([1]);
  });

  it('внутри группы сортирует по имени, а не по id', () => {
    const groups = pickerGroups([
      person({ id: 3, name: 'Яна Яковлева' }),
      person({ id: 7, name: 'Борис Борисов' }),
      person({ id: 5, name: 'Анна Андреева' }),
    ]);

    expect(groups[0]?.people.map((p) => p.name))
      .toEqual(['Анна Андреева', 'Борис Борисов', 'Яна Яковлева']);
  });

  it('клиенты — третья группа: заказчик не исполнитель по умолчанию', () => {
    const groups = pickerGroups([
      person({ id: 9, kind: 'client', name: 'Клиент Клиентов' }),
      person({ id: 1 }),
      person({ id: 158, kind: 'agent' }),
    ]);

    expect(groups.map((g) => g.key)).toEqual(['agent', 'staff', 'client']);
  });

  it('пустые группы не показываются', () => {
    expect(pickerGroups([person({ id: 1 })]).map((g) => g.key)).toEqual(['staff']);
    expect(pickerGroups([])).toEqual([]);
  });

  it('исключает тех, кого просили не показывать (уже назначенных)', () => {
    const groups = pickerGroups(
      [person({ id: 1 }), person({ id: 2 }), person({ id: 158, kind: 'agent' })],
      { exclude: [2, 158] }
    );

    expect(groups.flatMap((g) => g.people.map((p) => p.id))).toEqual([1]);
  });
});

describe('personLabel', () => {
  it('имя и фамилию отдаёт как есть', () => {
    expect(personLabel(person({ id: 1, name: 'Андрей Соколов' }))).toBe('Андрей Соколов');
  });

  it('склейка «имя + пустая фамилия» оставляет хвостовой пробел — убираем', () => {
    expect(personLabel(person({ id: 161, name: 'dev-bot ' }))).toBe('dev-bot');
  });

  it('без имени показывает логин, а не пустое место', () => {
    expect(personLabel(person({ id: 5, name: '  ', login: 'sales' }))).toBe('sales');
  });
});

describe('выбор исполнителя в карточке задачи (жучок №181)', () => {
  const team = [
    person({ id: 158, name: 'Клод Разработчик', kind: 'agent', login: 'claude' }),
    person({ id: 1, name: 'Андрей Соколов', login: 'admin' }),
    person({ id: 2, name: 'Виктор Пётров', login: 'victor' }),
  ];

  it('peopleFirst ставит сотрудников выше агентов', () => {
    expect(pickerGroups(team, { peopleFirst: true }).map((g) => g.key)).toEqual(['staff', 'agent']);
  });

  it('поиск «Сокол» находит человека по фамилии, без учёта регистра', () => {
    const found = pickerGroups(team, { query: 'сокол' }).flatMap((g) => g.people.map((p) => p.id));
    expect(found).toEqual([1]);
  });

  it('ищет и по логину, и «е» вместо «ё»', () => {
    expect(pickerGroups(team, { query: 'claude' }).flatMap((g) => g.people.map((p) => p.id))).toEqual([158]);
    expect(pickerGroups(team, { query: 'петров' }).flatMap((g) => g.people.map((p) => p.id))).toEqual([2]);
  });

  it('ничего не нашлось — пустой список, а не все подряд', () => {
    expect(pickerGroups(team, { query: 'zzz' })).toEqual([]);
  });
});

describe('фильтр «Все исполнители» на доске (GitLab #142)', () => {
  // Типовой состав: люди, агенты, заблокированные боты, отключённая «Проба».
  const roster = [
    person({ id: 1, name: 'Андрей Соколов' }),
    person({ id: 139, login: 'pne', name: 'pne ' }),
    person({ id: 158, name: 'Клод Разработчик', kind: 'agent' }),
    person({ id: 174, name: 'Бот Ассистент', kind: 'agent' }),
    person({ id: 161, login: 'dev-bot', name: 'dev-bot ', kind: 'agent', status: 'blocked' }),
    person({ id: 134, name: 'Проба ', status: 'disabled' }),
  ];

  it('сотрудники и агенты — отдельными группами с заголовками, люди первыми', () => {
    const groups = assigneeFilterGroups(roster);
    expect(groups.map((g) => g.label)).toEqual(['Сотрудники', 'Агенты']);
    expect(groups[0]!.people.map((p) => p.id)).toEqual([1, 139]);
    expect(groups[1]!.people.map((p) => p.id)).toEqual([174, 158]);
  });

  it('заблокированных и отключённых в фильтре нет', () => {
    const ids = assigneeFilterGroups(roster).flatMap((g) => g.people.map((p) => p.id));
    expect(ids).not.toContain(161);
    expect(ids).not.toContain(134);
  });
});
