// Подписи «Моей работы»: сроки, шаги и счёт спринта (GitLab #388).
import { describe, expect, it } from 'vitest';
import { PROJECT_ROLES } from '@avateam/shared';
import type { MyWork } from '../api/dev-my-work';
import {
  MAIN_BLOCKS, SIDE_BLOCKS, blocksForRoles, columnPlace, daysSince, deadlineLabel, hasEstimates, meetingDay,
  roleSummaryLabel, safeHttpUrl, scopeCount, shownTaskIds, sprintAction, sprintProgress, stepLabel, waitingAction,
} from './my-work';

const NOW = new Date(2026, 11, 13, 10, 0);
const at = (day: number, hour = 12): string => new Date(2026, 11, day, hour).toISOString();

describe('шаг пути словами', () => {
  const path = { steps: ['К работе', 'В работе', 'На проверке', 'На проде'], current: 1 };
  it('сколько дней задача на шаге', () => {
    expect(stepLabel({ path, since: at(11), onProdSince: null }, NOW)).toBe('в работе 2 дня');
    // 23 часа назад, но уже вчера.
    expect(stepLabel({ path, since: at(12, 11), onProdSince: null }, NOW)).toBe('в работе 1 день');
    expect(stepLabel({ path, since: at(13, 1), onProdSince: null }, NOW)).toBe('в работе с сегодня');
    expect(stepLabel({ path, since: null, onProdSince: null }, NOW)).toBe('в работе');
  });
  it('на проде — с какого числа, а не сколько дней', () => {
    expect(stepLabel({ path: { ...path, current: 3 }, since: at(12), onProdSince: at(12) }, NOW)).toBe('на проде с 12.12.26');
  });
});

describe('сроки', () => {
  it('считает календарные дни', () => {
    expect(daysSince('2026-12-11', NOW)).toBe(2);
    expect(daysSince('2026-12-18', NOW)).toBe(-5);
  });
  it.each([
    ['2026-12-18', 'осталось 5 дней', false], ['2026-12-14', 'остался 1 день', false], ['2026-12-13', 'сегодня', false],
    ['2026-12-11', 'просрочен на 2 дня', true], [null, 'без даты окончания', false],
  ])('%s → %s', (value, text, late) => expect(deadlineLabel(value, NOW)).toEqual({ text, late }));
  it('день встречи', () => {
    expect(meetingDay(at(13), NOW)).toBe('Сегодня');
    expect(meetingDay(at(14, 0), NOW)).toBe('Завтра');
    expect(meetingDay(at(16), NOW)).toBe('ср, 16.12.26');
  });
});

describe('счёт', () => {
  it('в очках, а без оценок — в задачах', () => {
    expect(sprintProgress({ points: 8, donePoints: 4, tasks: 5, doneTasks: 1 })).toEqual({ done: 4, total: 8, percent: 50, unit: 'очков' });
    expect(sprintProgress({ points: 0, donePoints: 0, tasks: 3, doneTasks: 1 })).toEqual({ done: 1, total: 3, percent: 33, unit: 'задач' });
  });
  it('числа на отборах и показанные задачи', () => {
    const work = {
      counts: { mine: 6, created: 4, watching: 9 }, sprint: { total: 1, items: [{ id: 1 }] },
      released: { total: 1, items: [{ id: 2 }] }, waiting: { total: 1, items: [{ id: 3 }] },
    } as unknown as MyWork;
    expect([scopeCount(work, 'created'), scopeCount(work, 'all'), scopeCount(null, 'mine')]).toEqual([4, null, null]);
    // Чужие задачи блока «Я жду» в список «на мне» и так не попадают.
    expect(shownTaskIds(work)).toEqual([1, 2]);
  });
});

describe('строка без лишнего (GitLab #402)', () => {
  it('на проде — проверить и закрыть, без исполнителя — назначить, иначе просто открыть', () => {
    const who = [{ id: 3, name: 'Антон' }];
    expect(waitingAction({ onProdSince: at(12), assignees: who })).toEqual({ action: 'Проверить', need: 'на проде — проверьте и закройте' });
    expect(waitingAction({ onProdSince: null, assignees: [] }).action).toBe('Назначить');
    expect(waitingAction({ onProdSince: null, assignees: who })).toEqual({ action: 'Открыть' });
  });
  it('колонка оценок есть, только если оценена хоть одна задача', () => {
    expect(hasEstimates([{ estimate: null }, { estimate: null }])).toBe(false);
    expect(hasEstimates([{ estimate: null }, { estimate: 0 }])).toBe(true);
  });
  it('своя открытая задача на проде в спринте предлагает проверить и закрыть', () => {
    expect(sprintAction({ onProdSince: at(12), statusActive: true }))
      .toEqual({ action: 'Проверить', need: 'на проде — проверьте и закройте' });
    expect(sprintAction({ onProdSince: at(12), statusActive: false })).toEqual({ action: 'Открыть' });
    expect(sprintAction({ onProdSince: null, statusActive: true })).toEqual({ action: 'Открыть' });
  });
});

describe('колонка рядом с шагом пути (GitLab #402)', () => {
  const task = (statusKey: string, statusName: string, columnName: string, columnStage: string | null, statusActive = true) =>
    ({ statusKey, statusName, statusActive, columnName, columnStage });
  it('карточка отстаёт от статуса — имя колонки уходит в подсказку', () => {
    expect(columnPlace(task('in_progress', 'В работе', 'Бэклог', 'backlog')))
      .toEqual({ column: null, hint: 'Карточка стоит в колонке «Бэклог», статус задачи — «В работе»' });
    expect(columnPlace(task('done', 'Готово', 'В работе', 'active', false)).column).toBeNull();
  });
  it('карточка обгоняет статус — то же самое', () => {
    expect(columnPlace(task('in_progress', 'В работе', 'Проверка', 'review')))
      .toEqual({ column: null, hint: 'Карточка стоит в колонке «Проверка», статус задачи — «В работе»' });
  });
  it.each([
    ['in_progress', 'active'], ['in_progress', 'waiting'], ['new', 'backlog'], ['review', 'review'],
  ])('статус %s и этап %s совпадают — колонка на месте, подсказки нет', (statusKey, stage) => {
    expect(columnPlace(task(statusKey, 'Статус', 'Колонка', stage))).toEqual({ column: 'Колонка' });
  });
  it('этап не задан или статус свой — сравнивать не с чем, колонка на месте', () => {
    expect(columnPlace(task('in_progress', 'В работе', 'Своя', null))).toEqual({ column: 'Своя' });
    expect(columnPlace(task('legal_check', 'У юристов', 'Бэклог', 'backlog'))).toEqual({ column: 'Бэклог' });
  });
});

describe('состав «Моей работы» по ролям и ссылки ревью (GitLab #388)', () => {
  it('ни одна роль не теряет ни одного блока и сохраняет полный набор', () => {
    for (const role of PROJECT_ROLES) {
      const layout = blocksForRoles([role.key]);
      expect(layout.focusRole).toBe(role.key);
      expect([...layout.main].sort()).toEqual([...MAIN_BLOCKS].sort());
      expect([...layout.side].sort()).toEqual([...SIDE_BLOCKS].sort());
    }
    expect(blocksForRoles([]).main).toEqual(MAIN_BLOCKS);
    expect(blocksForRoles(undefined).focusRole).toBeNull();
  });

  it('подстраивает порядок блоков под роль и выбирает главный фокус при нескольких ролях', () => {
    const qa = blocksForRoles(['qa']);
    expect(qa.main.indexOf('released')).toBeLessThan(qa.main.indexOf('sprint'));
    expect(qa.side[0]).toBe('releases');

    const lead = blocksForRoles(['developer', 'team_lead']);
    expect(lead.focusRole).toBe('team_lead');
    expect(lead.main.indexOf('reviews')).toBeLessThan(lead.main.indexOf('sprint'));
    expect(lead.main.indexOf('waiting')).toBeLessThan(lead.main.indexOf('sprint'));

    const pm = blocksForRoles(['product_manager']);
    expect(pm.main.indexOf('waiting')).toBeLessThan(pm.main.indexOf('sprint'));
    expect(pm.side[0]).toBe('releases');

    expect(roleSummaryLabel(['qa', 'developer'])).toBe('Разработчик · QA');
    expect(roleSummaryLabel([])).toBeNull();
  });

  it('safeHttpUrl пропускает только http/https', () => {
    expect(safeHttpUrl('https://git.example.com/avateam/avateam/-/merge_requests/1')).toBe('https://git.example.com/avateam/avateam/-/merge_requests/1');
    expect(safeHttpUrl('javascript:alert(1)')).toBeNull();
    expect(safeHttpUrl('')).toBeNull();
  });
});
