import { describe, expect, it } from 'vitest';
import { cloneableData, cloneScheduleAndPeople } from './record-clone.js';

/**
 * «Дублировать» у задачи (жучок №207): копия не получала срок и исполнителей
 * исходной, а правило задач требует и то и другое — POST /clone отвечал 400
 * «У задачи должен быть срок», и копия не создавалась вовсе.
 */
describe('cloneScheduleAndPeople', () => {
  const ACTOR = 7;

  it('переносит срок, начало и исполнителей исходной записи', () => {
    const got = cloneScheduleAndPeople({
      objectTypeKey: 'task',
      startAt: '2026-10-18T00:00:00.000Z',
      dueAt: '2026-10-20T14:59:00.000Z',
      assignees: [{ id: 3 }, { id: 5 }],
    }, ACTOR);
    expect(got).toEqual({
      startAt: '2026-10-18T00:00:00.000Z',
      dueAt: '2026-10-20T14:59:00.000Z',
      assigneeIds: [3, 5],
    });
  });

  it('даты из базы (Date) отдаёт строкой ISO — схема создания принимает только строку', () => {
    const got = cloneScheduleAndPeople({
      objectTypeKey: 'task',
      startAt: null,
      dueAt: new Date('2026-09-10T00:00:00.000Z'),
      assignees: [{ id: 3 }],
    }, ACTOR);
    expect(got.dueAt).toBe('2026-09-10T00:00:00.000Z');
    expect(got).not.toHaveProperty('startAt');
  });

  it('у задачи без исполнителя исполнителем копии становится тот, кто копирует', () => {
    const got = cloneScheduleAndPeople({ objectTypeKey: 'task', dueAt: '2026-10-20T00:00:00.000Z', assignees: [] }, ACTOR);
    expect(got.assigneeIds).toEqual([ACTOR]);
  });

  it('у записи другого типа пустой список исполнителей так и остаётся пустым', () => {
    const got = cloneScheduleAndPeople({ objectTypeKey: 'deal', assignees: [] }, ACTOR);
    expect(got).toEqual({ assigneeIds: [] });
  });

  it('без актора подставлять некого — список пустой, отказ объяснит правило задач', () => {
    const got = cloneScheduleAndPeople({ objectTypeKey: 'task', assignees: undefined }, null);
    expect(got.assigneeIds).toEqual([]);
  });
});

/**
 * GitLab #83 (T-04): «Дублировать» копировал отметки чек-листа и прошедший срок —
 * копия рождалась «1 из 2» и красной, просроченной.
 */
describe('копия не наследует отметки, паспорт и просрочку исходной', () => {
  const NOW = new Date('2026-10-20T03:00:00.000Z');
  const END_OF_TODAY = new Date('2026-10-20T14:59:00.000Z');
  const AT = { now: NOW, endOfToday: END_OF_TODAY };

  it('прошедший срок становится концом сегодняшнего дня, начало прежнего срока не переносится', () => {
    const got = cloneScheduleAndPeople({
      objectTypeKey: 'task',
      startAt: '2026-10-15T00:00:00.000Z',
      dueAt: '2026-10-18T14:59:00.000Z',
      assignees: [{ id: 3 }],
    }, 7, AT);
    expect(got).toEqual({ dueAt: END_OF_TODAY.toISOString(), assigneeIds: [3] });
  });

  it('будущий срок и начало переносятся как были', () => {
    const got = cloneScheduleAndPeople({
      objectTypeKey: 'task',
      startAt: '2026-10-21T00:00:00.000Z',
      dueAt: '2026-10-25T14:59:00.000Z',
      assignees: [{ id: 3 }],
    }, 7, AT);
    expect(got).toEqual({
      startAt: '2026-10-21T00:00:00.000Z', dueAt: '2026-10-25T14:59:00.000Z', assigneeIds: [3],
    });
  });

  it('без срока копия срок не получает — его решает правило типа', () => {
    expect(cloneScheduleAndPeople({ objectTypeKey: 'deal', assignees: [] }, 7, AT)).toEqual({ assigneeIds: [] });
  });

  it('пункты чек-листа копируются без отметок', () => {
    const data = cloneableData({
      checklist: [{ text: 'Позвонить', done: true }, { text: 'Написать', done: false }],
    });
    expect(data.checklist).toEqual([{ text: 'Позвонить', done: false }, { text: 'Написать', done: false }]);
  });

  it('служебный паспорт исходной уходит, метка «Разработки» и описание из переноса остаются', () => {
    const data = cloneableData({
      priority: 1,
      _planfixId: 123, _planfix: { id: 123 }, _commits: ['abc'], _weeekId: 'w1', _mergedInto: 5,
      _dev: true, _weeekDescription: '<p>описание</p>',
    });
    expect(data).toEqual({ priority: 1, _dev: true, _weeekDescription: '<p>описание</p>' });
  });

  it('при наличии актуальной страницы record_pages устаревшие импортированные описания не копируются в data (#542)', () => {
    const data = cloneableData({
      priority: 2,
      _dev: true,
      _weeekDescription: '<p>старый weeek</p>',
      _planfixDescription: '<p>старый planfix</p>',
      _backlogDescription: '<p>старый backlog</p>',
    }, { hasRecordPage: true });
    expect(data).toEqual({ priority: 2, _dev: true });
  });

  it('исходные данные не меняются', () => {
    const src = { checklist: [{ text: 'A', done: true }], _planfixId: 1 };
    cloneableData(src);
    expect(src).toEqual({ checklist: [{ text: 'A', done: true }], _planfixId: 1 });
  });

  it('пустые данные — пустой объект', () => {
    expect(cloneableData(null)).toEqual({});
    expect(cloneableData(undefined)).toEqual({});
  });
});
