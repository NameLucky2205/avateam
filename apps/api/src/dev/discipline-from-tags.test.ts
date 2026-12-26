// Перенос направления из тегов (GitLab #359): расчёт без базы.
import { describe, expect, it } from 'vitest';
import {
  disciplineFromTags, disciplineLabel, isCodeDiscipline, normalizeTaskDiscipline, TASK_DISCIPLINE_OPTIONS,
} from '@avateam/shared';
import { disciplinesInTags, planDisciplineTransfer, resolveAmbiguous } from './discipline-from-tags.js';

describe('направление работы', () => {
  it('понимает написания из тегов боевых досок', () => {
    expect(normalizeTaskDiscipline('Frontend')).toBe('frontend');
    expect(normalizeTaskDiscipline(' Mobile  Dev ')).toBe('mobile');
    expect(normalizeTaskDiscipline('UX')).toBe('design');
    expect(normalizeTaskDiscipline('UX/UI')).toBe('design');
    expect(normalizeTaskDiscipline('Management')).toBe('management');
    expect(normalizeTaskDiscipline('Motion')).toBe('motion');
    // Статусы и серьёзность, которые вели тегами, направлением не становятся.
    expect(normalizeTaskDiscipline('Можно тестировать')).toBeNull();
    expect(normalizeTaskDiscipline('баг')).toBeNull();
    expect(normalizeTaskDiscipline('EPIC')).toBeNull();
    expect(normalizeTaskDiscipline(7)).toBeNull();
  });

  it('подписи и признак «результат — код»', () => {
    expect(disciplineLabel('design')).toBe('UX/UI');
    expect(disciplineLabel('чужое')).toBe('—');
    expect(isCodeDiscipline('backend')).toBe(true);
    expect(isCodeDiscipline('management')).toBe(false);
    expect(isCodeDiscipline(null)).toBeNull();
    expect(TASK_DISCIPLINE_OPTIONS.filter((o) => !o.code).map((o) => o.value))
      .toEqual(['design', 'motion', 'management', 'content', 'docs']);
  });

  it('из тегов берёт направление, только если оно одно', () => {
    expect(disciplineFromTags(['Frontend', 'EPIC', '3'])).toBe('frontend');
    expect(disciplineFromTags(['UX', 'UX/UI'])).toBe('design');
    expect(disciplineFromTags(['Frontend', 'Backend'])).toBeNull();
    expect(disciplineFromTags(['EPIC'])).toBeNull();
    expect(disciplineFromTags(null)).toBeNull();
  });
});

describe('план переноса из тегов', () => {
  it('считает, кому что достанется, а спорные и без тегов оставляет человеку', () => {
    const { assign, report } = planDisciplineTransfer([
      { id: 1, title: 'Кнопка', tags: ['Frontend'] },
      { id: 2, title: 'Презентация', tags: ['Management', 'EPIC'] },
      { id: 3, title: 'Сквозная', tags: ['Frontend', 'Backend', 'Mobile Dev'] },
      { id: 4, title: 'Без тегов', tags: [] },
      { id: 5, title: 'Статус тегом', tags: ['Можно тестировать'] },
      { id: 6, title: 'Ролик', tags: ['Motion'] },
    ]);
    expect(assign).toEqual([
      { id: 1, discipline: 'frontend' }, { id: 2, discipline: 'management' }, { id: 6, discipline: 'motion' },
    ]);
    expect(report.candidates).toBe(6);
    expect(report.ambiguous).toBe(1);
    expect(report.untagged).toBe(2);
    expect(report.byDiscipline).toMatchObject({ frontend: 1, management: 1, motion: 1, backend: 0 });
    expect(report.sample[1]).toEqual({ recordId: 2, title: 'Презентация', tags: ['Management', 'EPIC'], discipline: 'management' });
  });

describe('спорные задачи: теги называют несколько направлений', () => {
  const rows = [
    { id: 1, title: 'Форма', tags: ['Frontend'] },
    { id: 2, title: 'Фулстек', tags: ['Backend', 'EPIC', 'Frontend'] },
    { id: 3, title: 'Фулстек 2', tags: ['Frontend', 'Backend'] },
    { id: 4, title: 'Ведёт менеджер', tags: ['Management', 'Backend'] },
    { id: 5, title: 'Без тегов', tags: ['EPIC'] },
  ];

  it('порядок направлений — как в тегах, без повторов', () => {
    expect(disciplinesInTags(['Backend', 'EPIC', 'Frontend', 'backend'])).toEqual(['backend', 'frontend']);
    expect(disciplinesInTags(null)).toEqual([]);
  });

  it('правила: skip оставляет человеку, first берёт первый тег, priority — ремесло раньше управления', () => {
    expect(resolveAmbiguous(['management', 'backend'], 'skip')).toBeNull();
    expect(resolveAmbiguous(['management', 'backend'], 'first')).toBe('management');
    expect(resolveAmbiguous(['management', 'backend'], 'priority')).toBe('backend');
    expect(resolveAmbiguous(['backend', 'frontend'], 'priority')).toBe('frontend');
    expect(resolveAmbiguous(['backend'], 'priority')).toBeNull();
  });

  it('по умолчанию спорные не трогаются, но сочетания посчитаны', () => {
    const { assign, report } = planDisciplineTransfer(rows);
    expect(assign).toEqual([{ id: 1, discipline: 'frontend' }]);
    expect(report).toMatchObject({ ambiguous: 3, resolved: 0, untagged: 1, ambiguousMode: 'skip' });
    expect(report.ambiguousCombos).toEqual([
      { disciplines: ['frontend', 'backend'], count: 2, resolvesTo: null },
      { disciplines: ['backend', 'management'], count: 1, resolvesTo: null },
    ]);
  });

  it('«по первому тегу» решает по порядку тегов задачи', () => {
    const { assign, report } = planDisciplineTransfer(rows, 'first');
    expect(assign).toEqual([
      { id: 1, discipline: 'frontend' }, { id: 2, discipline: 'backend' },
      { id: 3, discipline: 'frontend' }, { id: 4, discipline: 'management' },
    ]);
    expect(report).toMatchObject({ ambiguous: 0, resolved: 3, untagged: 1 });
  });

  it('«по приоритету» решает одинаково для сочетания и показывает исход', () => {
    const { assign, report } = planDisciplineTransfer(rows, 'priority');
    expect(assign.map((a) => a.discipline)).toEqual(['frontend', 'frontend', 'frontend', 'backend']);
    expect(report.byDiscipline).toMatchObject({ frontend: 3, backend: 1, management: 0 });
    expect(report.ambiguousCombos.map((c) => c.resolvesTo)).toEqual(['frontend', 'backend']);
  });
});
});
